import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, constants, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { EngineStartError, YtDlpNotFoundError, throwIfAborted } from '../errors.js';
import { silentLogger } from '../logger.js';
import type { Logger } from '../types.js';
import { defaultCacheDir } from '../utils/fs.js';
import { extractZip } from '../utils/zip.js';
import { releaseAsset, releaseZip, versionDate } from './platform.js';
import { probeEngine } from './run.js';

export const YTDLP_ENV = 'STREAMFETCH_YTDLP_PATH';
/** `onefile` keeps the single-file build instead of the one-directory build (for debugging). */
export const YTDLP_LAYOUT_ENV = 'STREAMFETCH_YTDLP_LAYOUT';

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

type Layout = 'onedir' | 'onefile';

interface ManagedState {
  version: string;
  channel: YtDlpChannel;
  asset: string;
  sha256: string;
  installedAt: number;
  checkedAt: number;
  /** `onedir` = the one-directory build in `yt-dlp-app/` (no unpacking per run); missing = the single-file build. */
  layout?: Layout;
  /** `onedir` only: the program inside `yt-dlp-app/`. */
  entry?: string;
  /** Version kept as a backup (`prev-yt-dlp[-app]`) so a bad update can be rolled back. */
  previous?: string;
  previousLayout?: Layout;
  /** When the one-directory build last failed for a lasting reason; it is not retried for a few days. */
  onedirFailedAt?: number;
}

/** A managed install: either one file, or a folder with the program inside. */
interface Slot {
  layout: Layout;
  /** What gets moved around: the file, or the `yt-dlp-app` folder. */
  root: string;
  /** What gets run. */
  path: string;
}

const DAY_MS = 24 * 3600 * 1000;
/** A PATH copy older than this is skipped in favour of a fresh managed one: extractors rot quickly. */
const STALE_PATH_VERSION_MS = 90 * DAY_MS;
/** After a lasting failure of the one-directory build, wait this long before trying it again. */
const ONEDIR_RETRY_MS = 7 * DAY_MS;
const PROBE_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const APP_DIR = 'yt-dlp-app';
const BACKUP_APP_DIR = 'prev-yt-dlp-app';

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

/** The previous single-file binary, kept next to the current one for rollback. */
function backupBinaryName(): string {
  return `prev-${managedBinaryName()}`;
}

function onefileSlot(dir: string): Slot {
  const file = path.join(dir, managedBinaryName());
  return { layout: 'onefile', root: file, path: file };
}

function onedirSlot(dir: string, entry: string): Slot {
  const root = path.join(dir, APP_DIR);
  return { layout: 'onedir', root, path: path.join(root, entry) };
}

function backupRoot(dir: string, layout: Layout): string {
  return path.join(dir, layout === 'onedir' ? BACKUP_APP_DIR : backupBinaryName());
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
  return probeEngine(binary, ['--version', '--ignore-config'], PROBE_TIMEOUT_MS, signal);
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

/** Touch `checkedAt` on whatever the state file holds right now (it may have changed since it was read). */
async function markChecked(dir: string): Promise<void> {
  const state = await readState(dir);
  if (state) await writeState(dir, { ...state, checkedAt: Date.now() }).catch(() => undefined);
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** The working managed install, if any: the one-directory build first, then the single file. */
async function currentSlot(dir: string): Promise<Slot | undefined> {
  const state = await readState(dir);
  if (state?.layout === 'onedir' && state.entry && path.basename(state.entry) === state.entry) {
    const slot = onedirSlot(dir, state.entry);
    if (await isExecutable(slot.path)) return slot;
  }
  const single = onefileSlot(dir);
  return (await isExecutable(single.path)) ? single : undefined;
}

/** The program inside an unpacked one-directory build: the one regular file next to `_internal/`. */
async function findEntry(appDir: string): Promise<string> {
  const files = (await readdir(appDir, { withFileTypes: true }))
    .filter((item) => item.isFile())
    .map((item) => item.name)
    .filter((name) => (process.platform === 'win32' ? name.toLowerCase().endsWith('.exe') : true));
  const entry = files.length === 1 ? files[0] : files.find((name) => name.startsWith('yt-dlp'));
  if (!entry) throw new Error('the archive has no yt-dlp program in it');
  return entry;
}

/** Whether the single-file install could (and should) move to the one-directory build. */
function wantsOnedir(
  slot: Slot | undefined,
  state: ManagedState | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  if (!slot || slot.layout !== 'onefile' || !releaseZip() || env[YTDLP_LAYOUT_ENV] === 'onefile')
    return false;
  return !state?.onedirFailedAt || Date.now() - state.onedirFailedAt > ONEDIR_RETRY_MS;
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

class DownloadError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Download `url` to `file` and return its SHA-256. */
async function downloadTo(
  url: string,
  file: string,
  fetchFn: typeof fetch,
  signal: AbortSignal | undefined,
  mode: number,
): Promise<string> {
  const response = await fetchFn(url, { signal: withTimeout(signal, DOWNLOAD_TIMEOUT_MS) });
  const name = url.slice(url.lastIndexOf('/') + 1);
  if (!response.ok || !response.body)
    throw new DownloadError(`${name}: HTTP ${response.status}`, response.status);
  const hash = createHash('sha256');
  const hashing = Readable.fromWeb(response.body as never).on('data', (chunk: Buffer) => hash.update(chunk));
  await pipeline(hashing, createWriteStream(file, { mode }));
  return hash.digest('hex');
}

/** How the one-directory install failed: `missing` and `broken` are lasting, `transient` is worth a retry. */
class OnedirError extends Error {
  constructor(
    message: string,
    readonly kind: 'missing' | 'broken' | 'transient',
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

interface InstallContext {
  dir: string;
  base: string;
  channel: YtDlpChannel;
  fetch: typeof fetch;
  logger: Logger;
  signal: AbortSignal | undefined;
  sums: Map<string, string>;
  state: ManagedState | undefined;
}

/** Set the working install aside as the backup (replacing any older backup). Returns what was kept. */
async function stashPrior(
  dir: string,
  prior: Slot | undefined,
  signal: AbortSignal | undefined,
): Promise<{ previous?: string; previousLayout?: Layout }> {
  if (!prior) return {};
  const version = await probeYtDlpVersion(prior.path, signal).catch((error: unknown) => {
    throwIfAborted(signal);
    void error;
    return undefined;
  });
  if (!version) {
    // Not running: there is nothing worth keeping.
    await rm(prior.root, { recursive: true, force: true }).catch(() => undefined);
    return {};
  }
  await rm(backupRoot(dir, 'onefile'), { force: true }).catch(() => undefined);
  await rm(backupRoot(dir, 'onedir'), { recursive: true, force: true }).catch(() => undefined);
  await rename(prior.root, backupRoot(dir, prior.layout));
  return { previous: version, previousLayout: prior.layout };
}

async function installOnedir(context: InstallContext, asset: string): Promise<ResolvedYtDlp> {
  const { dir, logger, signal } = context;
  const expected = context.sums.get(asset);
  if (!expected) throw new OnedirError(`no checksum published for ${asset}`, 'missing');

  const stamp = `${process.pid}-${Date.now()}`;
  const zipFile = path.join(dir, `.new-${stamp}.zip`);
  const unpacked = path.join(dir, `.new-${stamp}-app`);
  try {
    try {
      const actual = await downloadTo(`${context.base}/${asset}`, zipFile, context.fetch, signal, 0o644);
      if (actual !== expected) throw new OnedirError(`checksum mismatch for ${asset}`, 'broken');
    } catch (cause) {
      throwIfAborted(signal);
      if (cause instanceof OnedirError) throw cause;
      const status = cause instanceof DownloadError ? cause.status : undefined;
      const lasting = status !== undefined && status >= 400 && status < 500 && status !== 429;
      throw new OnedirError((cause as Error).message, lasting ? 'missing' : 'transient', { cause });
    }

    let entry: string;
    try {
      await extractZip(zipFile, unpacked);
      await rm(zipFile, { force: true });
      entry = await findEntry(unpacked);
      await chmod(path.join(unpacked, entry), 0o755);
    } catch (cause) {
      throw new OnedirError(`could not unpack ${asset}: ${(cause as Error).message}`, 'broken', { cause });
    }

    // Self-test: it must run before it replaces anything.
    const version = await probeYtDlpVersion(path.join(unpacked, entry), signal).catch((error: unknown) => {
      throwIfAborted(signal);
      void error;
      return undefined;
    });
    if (!version) throw new OnedirError('the one-directory yt-dlp does not run here', 'broken');

    const slot = onedirSlot(dir, entry);
    let kept: { previous?: string; previousLayout?: Layout };
    try {
      kept = await stashPrior(dir, await currentSlot(dir), signal);
      await rm(slot.root, { recursive: true, force: true });
      await rename(unpacked, slot.root);
    } catch (cause) {
      throwIfAborted(signal);
      throw new OnedirError(`could not put yt-dlp in place: ${(cause as Error).message}`, 'transient', {
        cause,
      });
    }

    const now = Date.now();
    await writeState(dir, {
      version,
      channel: context.channel,
      asset,
      sha256: expected,
      installedAt: now,
      checkedAt: now,
      layout: 'onedir',
      entry,
      ...(kept.previous && (kept.previous !== version || kept.previousLayout !== 'onedir')
        ? { previous: kept.previous, previousLayout: kept.previousLayout as Layout }
        : {}),
    });
    logger.info(`yt-dlp ${version} installed at ${slot.root}`);
    return { path: slot.path, source: 'managed', version };
  } finally {
    await rm(zipFile, { force: true }).catch(() => undefined);
    await rm(unpacked, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function installOnefile(
  context: InstallContext,
  target: { asset: string; binary: string },
  onedirFailedAt: number | undefined,
): Promise<ResolvedYtDlp> {
  const { dir, logger, signal } = context;
  const expected = context.sums.get(target.asset);
  const final = path.join(dir, managedBinaryName());
  // Keep the real extension (.exe on Windows) so the download can be test-run before it replaces anything.
  const temp = path.join(dir, `.new-${process.pid}-${Date.now()}-${managedBinaryName()}`);

  try {
    if (!expected) throw new Error(`no checksum published for ${target.asset}`);
    const actual = await downloadTo(`${context.base}/${target.asset}`, temp, context.fetch, signal, 0o755);
    if (actual !== expected) throw new Error(`checksum mismatch for ${target.asset}`);
    await chmod(temp, 0o755);
  } catch (cause) {
    await rm(temp, { force: true }).catch(() => undefined);
    throwIfAborted(signal);
    throw new YtDlpNotFoundError(`Could not install yt-dlp: ${(cause as Error).message}`, { cause });
  }

  // Self-test: the new build must run before it replaces the working one.
  const version = await probeYtDlpVersion(temp, signal).catch(async (error: unknown) => {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  });
  if (!version) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw new YtDlpNotFoundError('The downloaded yt-dlp does not run on this machine.', {
      hint:
        'If the temp folder is mounted noexec (common on game/bot panels), set STREAMFETCH_TMPDIR to a writable folder ' +
        'you can execute from, e.g. ./tmp. Otherwise install yt-dlp with your package manager and set STREAMFETCH_YTDLP_PATH.',
    });
  }

  // Keep the working copy as a backup, then swap atomically.
  let kept: { previous?: string; previousLayout?: Layout };
  try {
    kept = await stashPrior(dir, await currentSlot(dir), signal);
    await rm(final, { force: true }).catch(() => undefined);
    await rename(temp, final);
  } catch (cause) {
    await rm(temp, { force: true }).catch(() => undefined);
    throwIfAborted(signal);
    throw new YtDlpNotFoundError(`Could not put yt-dlp in place: ${(cause as Error).message}`, { cause });
  }

  const now = Date.now();
  await writeState(dir, {
    version,
    channel: context.channel,
    asset: target.asset,
    sha256: expected as string,
    installedAt: now,
    checkedAt: now,
    layout: 'onefile',
    ...(onedirFailedAt ? { onedirFailedAt } : {}),
    ...(kept.previous && (kept.previous !== version || kept.previousLayout !== 'onefile')
      ? { previous: kept.previous, previousLayout: kept.previousLayout as Layout }
      : {}),
  });
  logger.info(`yt-dlp ${version} installed at ${final}`);
  return { path: final, source: 'managed', version };
}

interface InstallOptions {
  cacheDir?: string | false | undefined;
  channel?: YtDlpChannel | undefined;
  fetch?: typeof fetch | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /**
   * `auto` (default): the one-directory build, falling back to the single file when that cannot be used.
   * `onedir`: only the one-directory build. `onefile`: only the single file.
   */
  layout?: 'auto' | Layout | undefined;
}

/**
 * Download, verify (SHA-256 from the release's own checksum file) and atomically install yt-dlp. The
 * one-directory build is preferred: it starts faster and, unlike the single-file build, does not unpack ~90 MB
 * into the temp folder on every start.
 */
export async function installYtDlp(options: InstallOptions): Promise<ResolvedYtDlp> {
  const logger = options.logger ?? silentLogger;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const channel = options.channel ?? 'stable';
  const env = options.env ?? process.env;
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

  let sums: Map<string, string>;
  try {
    logger.info(`Installing yt-dlp (${channel}) from github.com …`);
    const response = await fetchFn(`${base}/SHA2-256SUMS`, {
      signal: withTimeout(options.signal, NETWORK_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`checksum file: HTTP ${response.status}`);
    sums = parseChecksums(await response.text());
  } catch (cause) {
    throwIfAborted(options.signal);
    throw new YtDlpNotFoundError(`Could not install yt-dlp: ${(cause as Error).message}`, { cause });
  }

  const state = await readState(dir);
  const context: InstallContext = {
    dir,
    base,
    channel,
    fetch: fetchFn,
    logger,
    signal: options.signal,
    sums,
    state,
  };
  const wanted = options.layout ?? (env[YTDLP_LAYOUT_ENV] === 'onefile' ? 'onefile' : 'auto');
  const zip = releaseZip();
  let onedirFailedAt = state?.onedirFailedAt;

  if (wanted !== 'onefile' && zip) {
    const prior = await currentSlot(dir);
    const skip =
      wanted === 'auto' &&
      prior?.layout !== 'onedir' &&
      onedirFailedAt !== undefined &&
      Date.now() - onedirFailedAt < ONEDIR_RETRY_MS;
    if (!skip) {
      try {
        return await installOnedir(context, zip.asset);
      } catch (error) {
        throwIfAborted(options.signal);
        const failure =
          error instanceof OnedirError ? error : new OnedirError((error as Error).message, 'transient');
        logger.debug(`one-directory yt-dlp not used: ${failure.message}`);
        const lasting = failure.kind !== 'transient';
        // A working one-directory install stays as it is; the next check tries again.
        if (lasting && prior?.layout !== 'onedir') {
          onedirFailedAt = Date.now();
          if (state) await writeState(dir, { ...state, onedirFailedAt }).catch(() => undefined);
        }
        if (wanted === 'onedir' || !lasting || prior?.layout === 'onedir') {
          throw new YtDlpNotFoundError(`Could not install yt-dlp: ${failure.message}`, { cause: failure });
        }
      }
    }
  } else if (wanted === 'onedir') {
    throw new YtDlpNotFoundError(
      `No one-directory yt-dlp build exists for ${process.platform}/${process.arch}.`,
    );
  }
  return installOnefile(context, target, onedirFailedAt);
}

/** Go back to the yt-dlp that was installed before the last update. Throws when there is no backup. */
export async function rollbackYtDlp(options: {
  cacheDir?: string | false | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
}): Promise<ResolvedYtDlp> {
  const dir = managedDir(options.cacheDir);
  const state = await readState(dir);
  const order: Layout[] = state?.previousLayout === 'onedir' ? ['onedir', 'onefile'] : ['onefile', 'onedir'];

  for (const layout of order) {
    const backup = backupRoot(dir, layout);
    let entry: string | undefined;
    let runnable: string;
    if (layout === 'onedir') {
      entry = await findEntry(backup).catch(() => undefined);
      if (!entry) continue;
      runnable = path.join(backup, entry);
    } else {
      runnable = backup;
    }
    if (!(await isExecutable(runnable))) continue;
    const version = await probeYtDlpVersion(runnable, options.signal).catch(() => undefined);
    if (!version) continue;

    const target = layout === 'onedir' ? onedirSlot(dir, entry as string) : onefileSlot(dir);
    await rm(onefileSlot(dir).root, { force: true }).catch(() => undefined);
    await rm(onedirSlot(dir, 'x').root, { recursive: true, force: true }).catch(() => undefined);
    await rename(backup, target.root);
    if (state) {
      const { previous: _dropped, previousLayout: _layout, ...rest } = state;
      await writeState(dir, {
        ...rest,
        version,
        layout,
        ...(entry ? { entry } : {}),
        checkedAt: Date.now(),
      });
    }
    (options.logger ?? silentLogger).info(`Rolled back to yt-dlp ${version}`);
    return { path: target.path, source: 'managed', version };
  }
  throw new YtDlpNotFoundError('There is no earlier yt-dlp version to go back to.');
}

/** Reinstall the managed copy when a newer release exists. Returns the resolved binary either way. */
export async function updateYtDlp(
  options: InstallOptions & { force?: boolean | undefined },
): Promise<ResolvedYtDlp & { updated: boolean; previous?: string }> {
  const dir = managedDir(options.cacheDir);
  const channel = options.channel ?? 'stable';
  const env = options.env ?? process.env;
  const slot = await currentSlot(dir);
  const state = await readState(dir);
  const current = slot
    ? await probeYtDlpVersion(slot.path, options.signal).catch((error: unknown) => {
        throwIfAborted(options.signal);
        void error;
        return undefined;
      })
    : undefined;
  if (!slot || !current) {
    const installed = await installYtDlp(options);
    return { ...installed, updated: true };
  }
  const fetchFn = options.fetch ?? globalThis.fetch;
  const tag = await latestTag(channel, fetchFn, options.signal).catch((cause: unknown) => {
    throw new YtDlpNotFoundError(`Could not check for yt-dlp updates: ${(cause as Error).message}`, {
      cause,
    });
  });
  const migrate = options.layout !== 'onefile' && wantsOnedir(slot, state, env);
  const upToDate = current === tag && state?.channel === channel;
  if (upToDate && !options.force && !migrate) {
    if (state) await writeState(dir, { ...state, checkedAt: Date.now() });
    return { path: slot.path, source: 'managed', version: current, updated: false };
  }
  // Same version, only the layout changes: do not fall back to reinstalling the single file.
  const layout = upToDate && !options.force ? 'onedir' : options.layout;
  try {
    const installed = await installYtDlp({ ...options, layout });
    return { ...installed, updated: installed.version !== current, previous: current };
  } catch (error) {
    if (!(upToDate && !options.force)) throw error;
    // The migration did not work out; the current install keeps working.
    await markChecked(dir);
    return { path: slot.path, source: 'managed', version: current, updated: false };
  }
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
  let slot = await currentSlot(dir);
  if (slot) {
    let version: string | undefined;
    try {
      version = await probeYtDlpVersion(slot.path, options.signal);
    } catch (error) {
      throwIfAborted(options.signal);
      // The single-file build cannot unpack in this temp folder; the one-directory build does not need to.
      if (
        error instanceof EngineStartError &&
        slot.layout === 'onefile' &&
        options.autoInstall !== false &&
        releaseZip() &&
        env[YTDLP_LAYOUT_ENV] !== 'onefile'
      ) {
        logger.info('yt-dlp cannot unpack in the temp folder; switching to the one-directory build.');
        try {
          return await installYtDlp({ ...options, layout: 'onedir' });
        } catch (second) {
          throwIfAborted(options.signal);
          logger.debug(`switch failed: ${(second as Error).message}`);
        }
      }
      throw error;
    }
    if (!version) {
      // The managed copy is broken (interrupted update, bad build): use the backup if there is one.
      await rollbackYtDlp({ cacheDir: options.cacheDir, logger, signal: options.signal }).catch(
        () => undefined,
      );
      slot = await currentSlot(dir);
      version = slot ? await probeYtDlpVersion(slot.path, options.signal) : undefined;
    }
    if (slot && version) {
      const interval = updateIntervalMs(options.autoUpdate);
      const state = await readState(dir);
      const due = interval !== undefined && (!state || Date.now() - state.checkedAt > interval);
      const channelChanged = state !== undefined && state.channel !== channel;
      const migrate = interval !== undefined && wantsOnedir(slot, state, env);
      if ((due || channelChanged || migrate) && options.autoInstall !== false) {
        try {
          const updated = await updateYtDlp({ ...options, cacheDir: options.cacheDir });
          return { path: updated.path, source: 'managed', version: updated.version };
        } catch (error) {
          throwIfAborted(options.signal);
          logger.debug(
            `yt-dlp update check failed (continuing with ${version}): ${(error as Error).message}`,
          );
          await markChecked(dir);
        }
      }
      return { path: slot.path, source: 'managed', version };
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
