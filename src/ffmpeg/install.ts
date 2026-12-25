import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { FfmpegNotFoundError, throwIfAborted } from '../errors.js';
import { silentLogger } from '../logger.js';
import type { Logger } from '../types.js';
import { defaultCacheDir } from '../utils/fs.js';

/**
 * A fallback for machines where neither the optional `ffmpeg-static` package nor a system ffmpeg is there (for
 * example after `npm install --omit=optional`, or when its install script was blocked): the same static builds
 * ffmpeg-static ships, fetched once into `<cacheDir>/bin`. Every download is checked against the SHA-256 pinned below.
 */
export const FFMPEG_RELEASE = 'b6.1.1';
export const FFMPEG_DOWNLOAD_BASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download';
/** Override of the download host, the same variable ffmpeg-static honours (for mirrors behind a proxy). */
export const FFMPEG_MIRROR_ENV = 'FFMPEG_BINARIES_URL';

/** SHA-256 of the `.gz` files of release b6.1.1, by `<platform>-<arch>`. */
export const FFMPEG_CHECKSUMS: Readonly<Record<string, string>> = {
  'darwin-arm64': '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
  'darwin-x64': '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
  'linux-arm': '64b115a12f0ab77c277e3c418aae8b40ef881e75e746a0e2d066a206b9bc5172',
  'linux-arm64': '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0',
  'linux-ia32': '169b27c078a8ecedb814cac67afccf15a9868d63e9d74ef86088adefaa500d00',
  'linux-x64': 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa',
  'win32-x64': '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
};

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const PROBE_TIMEOUT_MS = 20_000;

/** The build for this machine (Windows on ARM runs the x64 build), or undefined when none exists. */
export function ffmpegTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { key: string; name: string; binary: string } | undefined {
  const key = platform === 'win32' && arch === 'arm64' ? 'win32-x64' : `${platform}-${arch}`;
  if (!(key in FFMPEG_CHECKSUMS)) return undefined;
  return { key, name: `ffmpeg-${key}.gz`, binary: platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg' };
}

/** Where the downloaded ffmpeg lives. */
export function managedFfmpegPath(cacheDir: string | false | undefined): string {
  const binary = ffmpegTarget()?.binary ?? (process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  return path.join(
    cacheDir === undefined || cacheDir === false ? defaultCacheDir() : cacheDir,
    'bin',
    binary,
  );
}

function runsFfmpeg(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(file, ['-version'], { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error, stdout) =>
      resolve(!error && /ffmpeg version/i.test(stdout)),
    );
  });
}

export interface InstallFfmpegOptions {
  cacheDir?: string | false | undefined;
  fetch?: typeof fetch | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** Replace the pinned checksums (tests, or a private mirror with its own builds). */
  checksums?: Readonly<Record<string, string>> | undefined;
}

/** Download, verify, unpack and test-run ffmpeg, then put it in place atomically. Returns its path. */
export async function installFfmpeg(options: InstallFfmpegOptions = {}): Promise<string> {
  const logger = options.logger ?? silentLogger;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const env = options.env ?? process.env;
  const target = ffmpegTarget();
  const expected = target ? (options.checksums ?? FFMPEG_CHECKSUMS)[target.key] : undefined;
  if (!target || !expected) {
    throw new FfmpegNotFoundError(`No ffmpeg build is available for ${process.platform}/${process.arch}.`, {
      hint: 'Install ffmpeg with your package manager and set STREAMFETCH_FFMPEG_PATH, or put it on PATH.',
    });
  }
  const final = managedFfmpegPath(options.cacheDir);
  const dir = path.dirname(final);
  const stamp = `${process.pid}-${Date.now()}`;
  const archive = path.join(dir, `.new-${stamp}-${target.name}`);
  const temp = path.join(dir, `.new-${stamp}-${target.binary}`);
  const base = (env[FFMPEG_MIRROR_ENV]?.trim() || FFMPEG_DOWNLOAD_BASE).replace(/\/+$/, '');
  const url = `${base}/${FFMPEG_RELEASE}/${target.name}`;

  try {
    await mkdir(dir, { recursive: true });
    logger.info(`Downloading ffmpeg ${FFMPEG_RELEASE} for ${target.key} (about 30 MB, once) …`);
    const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const response = await fetchFn(url, {
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (!response.ok || !response.body) throw new Error(`${target.name}: HTTP ${response.status}`);
    const hash = createHash('sha256');
    const hashing = Readable.fromWeb(response.body as never).on('data', (chunk: Buffer) =>
      hash.update(chunk),
    );
    await pipeline(hashing, createWriteStream(archive));
    if (hash.digest('hex') !== expected) throw new Error(`checksum mismatch for ${target.name}`);

    await pipeline(createReadStream(archive), createGunzip(), createWriteStream(temp, { mode: 0o755 }));
    await rm(archive, { force: true });
    await chmod(temp, 0o755);
    if (!(await runsFfmpeg(temp))) throw new Error('the downloaded ffmpeg does not run on this machine');
    await rm(final, { force: true }).catch(() => undefined);
    await rename(temp, final);
    logger.info(`ffmpeg installed at ${final}`);
    return final;
  } catch (cause) {
    throwIfAborted(options.signal);
    throw new FfmpegNotFoundError(`Could not download ffmpeg: ${(cause as Error).message}`, { cause });
  } finally {
    await rm(archive, { force: true }).catch(() => undefined);
    await rm(temp, { force: true }).catch(() => undefined);
  }
}
