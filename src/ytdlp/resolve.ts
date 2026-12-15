import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, constants, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { YtDlpNotFoundError, throwIfAborted } from '../errors.js';
import { silentLogger } from '../logger.js';
import type { Logger } from '../types.js';
import { defaultCacheDir } from '../utils/fs.js';
import { releaseAsset, versionDate } from './platform.js';
import { ytdlpEnv } from './run.js';

export const YTDLP_ENV = 'STREAMFETCH_YTDLP_PATH';

export type YtDlpChannel = 'stable' | 'nightly' | 'master';
export type YtDlpSource = 'option' | 'env' | 'managed' | 'path';

export interface ResolvedYtDlp {
  path: string;
  source: YtDlpSource;
  version: string;
}

export interface ResolveYtDlpOptions {
  /** Explicit binary (never updated or replaced). */
  path?: string | undefined;
  /** Cache root; the managed copy lives in `<cacheDir>/bin`. `false` = OS default is not used, install is refused. */
  cacheDir?: string | false | undefined;
  autoInstall?: boolean | undefined;
  autoUpdate?: boolean | 'daily' | 'weekly' | undefined;
  channel?: YtDlpChannel | undefined;
  fetch?: typeof fetch | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

interface ManagedState {
  version: string;
  channel: YtDlpChannel;
  asset: string;
  sha256: string;
  installedAt: number;
  checkedAt: number;
  /** Version kept as a backup (`prev-<binary>`) so a bad update can be rolled back. */
  previous?: string;
}

const DAY_MS = 24 * 3600 * 1000;
/** A PATH copy older than this is skipped in favour of a fresh managed one: extractors rot quickly. */
const STALE_PATH_VERSION_MS = 90 * DAY_MS;
const PROBE_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

const REPOS: Record<YtDlpChannel, string> = {
  stable: 'yt-dlp/yt-dlp',
  nightly: 'yt-dlp/yt-dlp-nightly-builds',
  master: 'yt-dlp/yt-dlp-master-builds',
};

export function managedDir(cacheDir: string | false | undefined): string {
  return path.join(cacheDir === undefined || cacheDir === false ? defaultCacheDir() : cacheDir, 'bin');
}

function managedBinaryName(): string {
  return releaseAsset()?.binary ?? (process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
}

/** The previous managed binary, kept next to the current one for rollback. */
function backupBinaryName(): string {
  return `prev-${managedBinaryName()}`;
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `yt-dlp --version` with a deadline; undefined when the binary does not run. */
export function probeYtDlpVersion(binary: string, signal?: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binary, ['--version', '--ignore-config'], {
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
    const onAbort = () => {
      child.kill('SIGKILL');
      done(undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function findOnPath(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const names = process.platform === 'win32' ? ['yt-dlp.exe', 'yt-dlp.cmd', 'yt-dlp'] : ['yt-dlp'];
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

async function readState(dir: string): Promise<ManagedState | undefined> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'yt-dlp.json'), 'utf8')) as ManagedState;
  } catch {
    return undefined;
  }
}

async function writeState(dir: string, state: ManagedState): Promise<void> {
  await writeFile(path.join(dir, 'yt-dlp.json'), JSON.stringify(state, null, 2), 'utf8');
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Latest release tag without touching the rate-limited API: the `latest` URL redirects to it. */
export async function latestTag(
  channel: YtDlpChannel,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  const response = await fetchFn(`https://github.com/${REPOS[channel]}/releases/latest`, {
    redirect: 'manual',
    signal: withTimeout(signal, NETWORK_TIMEOUT_MS),
  });
  await response.body?.cancel().catch(() => undefined);
  const location = response.headers.get('location') ?? '';
  const tag = /\/tag\/([^/?#]+)/.exec(location)?.[1];
  if (!tag) throw new Error(`could not read the latest ${channel} release (HTTP ${response.status})`);
  return decodeURIComponent(tag);
}

function parseChecksums(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (match) map.set(match[2] as string, (match[1] as string).toLowerCase());
  }
  return map;
}

/** Download, verify (SHA-256 from the release's own checksum file) and atomically install yt-dlp. */
export async function installYtDlp(options: {
  cacheDir?: string | false | undefined;
  channel?: YtDlpChannel | undefined;
  fetch?: typeof fetch | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
}): Promise<ResolvedYtDlp> {
  const logger = options.logger ?? silentLogger;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const channel = options.channel ?? 'stable';
  const target = releaseAsset();
  if (!target) {
    throw new YtDlpNotFoundError(
      `No standalone yt-dlp build exists for ${process.platform}/${process.arch}.`,
      {
        hint: 'Install yt-dlp with your package manager (needs Python) and set STREAMFETCH_YTDLP_PATH or put it on PATH.',
      },
    );
  }
  const dir = managedDir(options.cacheDir);
  await mkdir(dir, { recursive: true });
  const base = `https://github.com/${REPOS[channel]}/releases/latest/download`;
  const final = path.join(dir, managedBinaryName());
  const backup = path.join(dir, backupBinaryName());
  // Keep the real extension (.exe on Windows) so the download can be test-run before it replaces anything.
  const temp = path.join(dir, `.new-${process.pid}-${Date.now()}-${managedBinaryName()}`);
  let previousVersion: string | undefined;

  try {
    logger.info(`Installing yt-dlp (${channel}) from github.com …`);
    const sums = await fetchFn(`${base}/SHA2-256SUMS`, {
      signal: withTimeout(options.signal, NETWORK_TIMEOUT_MS),
    });
    if (!sums.ok) throw new Error(`checksum file: HTTP ${sums.status}`);
    const expected = parseChecksums(await sums.text()).get(target.asset);
    if (!expected) throw new Error(`no checksum published for ${target.asset}`);

    const response = await fetchFn(`${base}/${target.asset}`, {
      signal: withTimeout(options.signal, DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) throw new Error(`${target.asset}: HTTP ${response.status}`);
    const hash = createHash('sha256');
    const hashing = Readable.fromWeb(response.body as never).on('data', (chunk: Buffer) =>
      hash.update(chunk),
    );
    await pipeline(hashing, createWriteStream(temp, { mode: 0o755 }));
    const actual = hash.digest('hex');
    if (actual !== expected) throw new Error(`checksum mismatch for ${target.asset}`);
    await chmod(temp, 0o755);
  } catch (cause) {
    await rm(temp, { force: true }).catch(() => undefined);
    throwIfAborted(options.signal);
    throw new YtDlpNotFoundError(`Could not install yt-dlp: ${(cause as Error).message}`, { cause });
  }

  // Self-test: the new build must run before it replaces the working one.
  const version = await probeYtDlpVersion(temp, options.signal);
  if (!version) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw new YtDlpNotFoundError('The downloaded yt-dlp does not run on this machine.', {
      hint:
        'If the temp folder is mounted noexec (common on game/bot panels), set STREAMFETCH_TMPDIR to a writable folder ' +
        'you can execute from, e.g. ./tmp. Otherwise install yt-dlp with your package manager and set STREAMFETCH_YTDLP_PATH.',
    });
  }

  // Keep the working copy as a backup, then swap atomically.
  if (await isExecutable(final)) {
    previousVersion = await probeYtDlpVersion(final, options.signal);
    if (previousVersion) {
      await rm(backup, { force: true }).catch(() => undefined);
      await rename(final, backup).catch(() => undefined);
    }
  }
  await rm(final, { force: true }).catch(() => undefined);
  await rename(temp, final);

  const now = Date.now();
  await writeState(dir, {
    version,
    channel,
    asset: target.asset,
    sha256: (await sha256File(final)) ?? '',
    installedAt: now,
    checkedAt: now,
    ...(previousVersion && previousVersion !== version ? { previous: previousVersion } : {}),
  });
  logger.info(`yt-dlp ${version} installed at ${final}`);
  return { path: final, source: 'managed', version };
}

/** Go back to the yt-dlp that was installed before the last update. Throws when there is no backup. */
export async function rollbackYtDlp(options: {
  cacheDir?: string | false | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
}): Promise<ResolvedYtDlp> {
  const dir = managedDir(options.cacheDir);
  const final = path.join(dir, managedBinaryName());
  const backup = path.join(dir, backupBinaryName());
  const version = (await isExecutable(backup)) ? await probeYtDlpVersion(backup, options.signal) : undefined;
  if (!version) throw new YtDlpNotFoundError('There is no earlier yt-dlp version to go back to.');
  await rm(final, { force: true }).catch(() => undefined);
  await rename(backup, final);
  const state = await readState(dir);
  if (state) {
    const { previous: _dropped, ...rest } = state;
    await writeState(dir, { ...rest, version, checkedAt: Date.now() });
  }
  (options.logger ?? silentLogger).info(`Rolled back to yt-dlp ${version}`);
  return { path: final, source: 'managed', version };
}

async function sha256File(file: string): Promise<string | undefined> {
  try {
    return createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  } catch {
    return undefined;
  }
}

/** Reinstall the managed copy when a newer release exists. Returns the resolved binary either way. */
export async function updateYtDlp(options: {
  cacheDir?: string | false | undefined;
  channel?: YtDlpChannel | undefined;
  fetch?: typeof fetch | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
  force?: boolean | undefined;
}): Promise<ResolvedYtDlp & { updated: boolean; previous?: string }> {
  const dir = managedDir(options.cacheDir);
  const channel = options.channel ?? 'stable';
  const binary = path.join(dir, managedBinaryName());
  const state = await readState(dir);
  const current = (await isExecutable(binary)) ? await probeYtDlpVersion(binary, options.signal) : undefined;
  if (!current) {
    const installed = await installYtDlp(options);
    return { ...installed, updated: true };
  }
  const fetchFn = options.fetch ?? globalThis.fetch;
  const tag = await latestTag(channel, fetchFn, options.signal).catch((cause: unknown) => {
    throw new YtDlpNotFoundError(`Could not check for yt-dlp updates: ${(cause as Error).message}`, {
      cause,
    });
  });
  const upToDate = current === tag && state?.channel === channel;
  if (upToDate && !options.force) {
    if (state) await writeState(dir, { ...state, checkedAt: Date.now() });
    return { path: binary, source: 'managed', version: current, updated: false };
  }
  const installed = await installYtDlp(options);
  return { ...installed, updated: installed.version !== current, previous: current };
}

function updateIntervalMs(setting: ResolveYtDlpOptions['autoUpdate']): number | undefined {
  if (setting === false) return undefined;
  if (setting === 'weekly') return 7 * DAY_MS;
  return DAY_MS; // default: check once a day (one small request, never blocks on failure)
}

/**
 * Find the yt-dlp to run: explicit path, `STREAMFETCH_YTDLP_PATH`, the managed copy (kept fresh), a recent
 * copy on PATH, and finally a fresh install from GitHub.
 */
export async function resolveYtDlp(options: ResolveYtDlpOptions = {}): Promise<ResolvedYtDlp> {
  const env = options.env ?? process.env;
  const logger = options.logger ?? silentLogger;
  const channel = options.channel ?? 'stable';

  const explicit = options.path ?? (env[YTDLP_ENV]?.trim() || undefined);
  if (explicit) {
    const version = await probeYtDlpVersion(explicit, options.signal);
    if (!version) {
      throw new YtDlpNotFoundError(`yt-dlp at ${explicit} does not run.`, {
        hint: `Check the path given via ${options.path ? 'the ytdlpPath option' : YTDLP_ENV}.`,
      });
    }
    return { path: explicit, source: options.path ? 'option' : 'env', version };
  }

  const dir = managedDir(options.cacheDir);
  const managed = path.join(dir, managedBinaryName());
  if ((await isExecutable(managed)) && !(await probeYtDlpVersion(managed, options.signal))) {
    // The managed copy is broken (interrupted update, bad build): use the backup if there is one.
    await rollbackYtDlp({ cacheDir: options.cacheDir, logger, signal: options.signal }).catch(
      () => undefined,
    );
  }
  if (await isExecutable(managed)) {
    let version = await probeYtDlpVersion(managed, options.signal);
    if (version) {
      const interval = updateIntervalMs(options.autoUpdate);
      const state = await readState(dir);
      const due = interval !== undefined && (!state || Date.now() - state.checkedAt > interval);
      const channelChanged = state !== undefined && state.channel !== channel;
      if ((due || channelChanged) && options.autoInstall !== false) {
        try {
          const updated = await updateYtDlp({ ...options, cacheDir: options.cacheDir });
          version = updated.version;
        } catch (error) {
          logger.debug(
            `yt-dlp update check failed (continuing with ${version}): ${(error as Error).message}`,
          );
          if (state) await writeState(dir, { ...state, checkedAt: Date.now() }).catch(() => undefined);
        }
      }
      return { path: managed, source: 'managed', version };
    }
  }

  const onPath = await findOnPath(env);
  if (onPath) {
    const version = await probeYtDlpVersion(onPath, options.signal);
    if (version) {
      const released = versionDate(version);
      const stale = released !== undefined && Date.now() - released > STALE_PATH_VERSION_MS;
      if (!stale || options.autoInstall === false) return { path: onPath, source: 'path', version };
      logger.info(`yt-dlp ${version} on PATH is older than 90 days; installing a fresh managed copy.`);
    }
  }

  if (options.autoInstall === false) {
    throw new YtDlpNotFoundError();
  }
  return installYtDlp(options);
}
