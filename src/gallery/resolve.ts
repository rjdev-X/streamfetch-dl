import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GalleryDlNotFoundError, throwIfAborted } from '../errors.js';
import { ensureExecutable, findOnPath } from '../ffmpeg/resolve.js';
import { silentLogger } from '../logger.js';
import type { Logger } from '../types.js';
import { defaultCacheDir } from '../utils/fs.js';
import { ytdlpEnv } from '../ytdlp/run.js';

export const GALLERYDL_ENV = 'STREAMFETCH_GALLERYDL_PATH';

export type GalleryDlSource = 'option' | 'env' | 'managed' | 'path';

export interface ResolvedGalleryDl {
  path: string;
  source: GalleryDlSource;
  version: string;
}

/** gallery-dl is developed on Codeberg; releases there carry the standalone builds. */
const WEB = 'https://codeberg.org/mikf/gallery-dl';
const API = 'https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest';
/** Used only when Codeberg cannot be asked for the latest release. */
export const PINNED_TAG = 'v1.32.22';

const DAY_MS = 24 * 3600 * 1000;
const PROBE_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

interface ManagedState {
  version: string;
  tag: string;
  asset: string;
  /** Codeberg publishes no checksum file; this is the hash of what was downloaded (for your own audits). */
  sha256: string;
  installedAt: number;
  checkedAt: number;
  previous?: string;
}

/** Standalone builds exist for Windows and Linux x64; macOS and others need `pip install gallery-dl`. */
export function galleryAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl = false,
): { asset: string; binary: string } | undefined {
  if (platform === 'win32') return { asset: 'gallery-dl.exe', binary: 'gallery-dl.exe' };
  if (platform === 'linux' && arch === 'x64' && !musl)
    return { asset: 'gallery-dl.bin', binary: 'gallery-dl' };
  return undefined;
}

export function galleryDir(cacheDir: string | false | undefined): string {
  return path.join(cacheDir === undefined || cacheDir === false ? defaultCacheDir() : cacheDir, 'bin');
}

const binaryName = (): string =>
  galleryAsset()?.binary ?? (process.platform === 'win32' ? 'gallery-dl.exe' : 'gallery-dl');
const backupName = (): string => `prev-${binaryName()}`;

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function probeGalleryDlVersion(binary: string, signal?: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binary, ['--version'], {
        env: ytdlpEnv(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve(undefined);
      return;
    }
    let out = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.on('error', () => done(undefined));
    child.on('close', (code) => done(code === 0 && out.trim() ? out.trim().split(/\r?\n/)[0] : undefined));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(undefined);
    }, PROBE_TIMEOUT_MS);
    signal?.addEventListener(
      'abort',
      () => {
        child.kill('SIGKILL');
        done(undefined);
      },
      { once: true },
    );
  });
}

/** Latest release tag (`v1.32.18`): Codeberg API first, then the `latest` redirect, then the pinned tag. */
export async function latestGalleryTag(fetchFn: typeof fetch, signal?: AbortSignal): Promise<string> {
  try {
    const response = await fetchFn(API, {
      headers: { accept: 'application/json' },
      signal: withTimeout(signal, NETWORK_TIMEOUT_MS),
    });
    if (response.ok) {
      const body = (await response.json()) as { tag_name?: unknown };
      if (typeof body.tag_name === 'string' && /^v?\d+(\.\d+)+/.test(body.tag_name)) return body.tag_name;
    }
  } catch {
    throwIfAborted(signal);
  }
  try {
    const response = await fetchFn(`${WEB}/releases/latest`, {
      redirect: 'manual',
      signal: withTimeout(signal, NETWORK_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    const tag = /\/tag\/([^/?#]+)/.exec(response.headers.get('location') ?? '')?.[1];
    if (tag) return decodeURIComponent(tag);
  } catch {
    throwIfAborted(signal);
  }
  return PINNED_TAG;
}

async function readState(dir: string): Promise<ManagedState | undefined> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'gallery-dl.json'), 'utf8')) as ManagedState;
  } catch {
    return undefined;
  }
}

const writeState = (dir: string, state: ManagedState) =>
  writeFile(path.join(dir, 'gallery-dl.json'), JSON.stringify(state, null, 2), 'utf8');

interface InstallOptions {
  cacheDir?: string | false | undefined;
  fetch?: typeof fetch | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
}

/** Download gallery-dl, test-run it, keep the working copy as a backup, then swap atomically. */
export async function installGalleryDl(options: InstallOptions): Promise<ResolvedGalleryDl> {
  const logger = options.logger ?? silentLogger;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const target = galleryAsset();
  if (!target) {
    throw new GalleryDlNotFoundError(
      `No standalone gallery-dl build exists for ${process.platform}/${process.arch}.`,
      {
        hint: 'Install it with `pip install gallery-dl`, then put it on PATH or set STREAMFETCH_GALLERYDL_PATH.',
      },
    );
  }
  const dir = galleryDir(options.cacheDir);
  await mkdir(dir, { recursive: true });
  const final = path.join(dir, binaryName());
  const backup = path.join(dir, backupName());
  const temp = path.join(dir, `.new-${process.pid}-${Date.now()}-${binaryName()}`);
  const tag = await latestGalleryTag(fetchFn, options.signal);
  let sha256: string;

  try {
    logger.info(`Installing gallery-dl ${tag} from codeberg.org …`);
    const response = await fetchFn(`${WEB}/releases/download/${tag}/${target.asset}`, {
      signal: withTimeout(options.signal, DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) throw new Error(`${target.asset}: HTTP ${response.status}`);
    const hash = createHash('sha256');
    const hashing = Readable.fromWeb(response.body as never).on('data', (chunk: Buffer) =>
      hash.update(chunk),
    );
    await pipeline(hashing, createWriteStream(temp, { mode: 0o755 }));
    sha256 = hash.digest('hex');
    await chmod(temp, 0o755);
  } catch (cause) {
    await rm(temp, { force: true }).catch(() => undefined);
    throwIfAborted(options.signal);
    throw new GalleryDlNotFoundError(`Could not install gallery-dl: ${(cause as Error).message}`, { cause });
  }

  const version = await probeGalleryDlVersion(temp, options.signal);
  if (!version) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw new GalleryDlNotFoundError('The downloaded gallery-dl does not run on this machine.', {
      hint: 'If the temp folder is mounted noexec, set STREAMFETCH_TMPDIR to a folder you can execute from, or `pip install gallery-dl`.',
    });
  }

  let previous: string | undefined;
  if (await ensureExecutable(final)) {
    previous = await probeGalleryDlVersion(final, options.signal);
    if (previous) {
      await rm(backup, { force: true }).catch(() => undefined);
      await rename(final, backup).catch(() => undefined);
    }
  }
  await rm(final, { force: true }).catch(() => undefined);
  await rename(temp, final);
  const now = Date.now();
  await writeState(dir, {
    version,
    tag,
    asset: target.asset,
    sha256,
    installedAt: now,
    checkedAt: now,
    ...(previous && previous !== version ? { previous } : {}),
  });
  logger.info(`gallery-dl ${version} installed at ${final}`);
  return { path: final, source: 'managed', version };
}

export async function updateGalleryDl(
  options: InstallOptions & { force?: boolean | undefined },
): Promise<ResolvedGalleryDl & { updated: boolean; previous?: string }> {
  const dir = galleryDir(options.cacheDir);
  const binary = path.join(dir, binaryName());
  const current = (await ensureExecutable(binary))
    ? await probeGalleryDlVersion(binary, options.signal)
    : undefined;
  if (!current) return { ...(await installGalleryDl(options)), updated: true };
  const tag = await latestGalleryTag(options.fetch ?? globalThis.fetch, options.signal);
  const state = await readState(dir);
  if (!options.force && tag.replace(/^v/, '') === current) {
    if (state) await writeState(dir, { ...state, checkedAt: Date.now() });
    return { path: binary, source: 'managed', version: current, updated: false };
  }
  const installed = await installGalleryDl(options);
  return { ...installed, updated: installed.version !== current, previous: current };
}

export async function rollbackGalleryDl(options: {
  cacheDir?: string | false | undefined;
  signal?: AbortSignal | undefined;
}): Promise<ResolvedGalleryDl> {
  const dir = galleryDir(options.cacheDir);
  const final = path.join(dir, binaryName());
  const backup = path.join(dir, backupName());
  const version = (await ensureExecutable(backup))
    ? await probeGalleryDlVersion(backup, options.signal)
    : undefined;
  if (!version) throw new GalleryDlNotFoundError('There is no earlier gallery-dl version to go back to.');
  await rm(final, { force: true }).catch(() => undefined);
  await rename(backup, final);
  const state = await readState(dir);
  if (state) {
    const { previous: _dropped, ...rest } = state;
    await writeState(dir, { ...rest, version, checkedAt: Date.now() });
  }
  return { path: final, source: 'managed', version };
}

export interface ResolveGalleryDlOptions extends InstallOptions {
  path?: string | undefined;
  autoInstall?: boolean | undefined;
  autoUpdate?: boolean | 'daily' | 'weekly' | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

/** Explicit path, `STREAMFETCH_GALLERYDL_PATH`, the managed copy (kept fresh), `PATH`, then a fresh install. */
export async function resolveGalleryDl(options: ResolveGalleryDlOptions = {}): Promise<ResolvedGalleryDl> {
  const env = options.env ?? process.env;
  const logger = options.logger ?? silentLogger;

  const explicit = options.path ?? (env[GALLERYDL_ENV]?.trim() || undefined);
  if (explicit) {
    const version = await probeGalleryDlVersion(explicit, options.signal);
    if (!version) {
      throw new GalleryDlNotFoundError(`gallery-dl at ${explicit} does not run.`, {
        hint: `Check the path given via ${options.path ? 'the gallerydlPath option' : GALLERYDL_ENV}.`,
      });
    }
    return { path: explicit, source: options.path ? 'option' : 'env', version };
  }

  const dir = galleryDir(options.cacheDir);
  const managed = path.join(dir, binaryName());
  if ((await ensureExecutable(managed)) && !(await probeGalleryDlVersion(managed, options.signal))) {
    await rollbackGalleryDl({ cacheDir: options.cacheDir, signal: options.signal }).catch(() => undefined);
  }
  if (await ensureExecutable(managed)) {
    let version = await probeGalleryDlVersion(managed, options.signal);
    if (version) {
      const interval =
        options.autoUpdate === false ? undefined : options.autoUpdate === 'weekly' ? 7 * DAY_MS : DAY_MS;
      const state = await readState(dir);
      const due = interval !== undefined && (!state || Date.now() - state.checkedAt > interval);
      if (due && options.autoInstall !== false) {
        try {
          version = (await updateGalleryDl(options)).version;
        } catch (error) {
          logger.debug(
            `gallery-dl update check failed (continuing with ${version}): ${(error as Error).message}`,
          );
          if (state) await writeState(dir, { ...state, checkedAt: Date.now() }).catch(() => undefined);
        }
      }
      return { path: managed, source: 'managed', version };
    }
  }

  const onPath = await findOnPath('gallery-dl', env);
  if (onPath) {
    const version = await probeGalleryDlVersion(onPath, options.signal);
    if (version) return { path: onPath, source: 'path', version };
  }
  if (options.autoInstall === false) throw new GalleryDlNotFoundError();
  return installGalleryDl(options);
}
