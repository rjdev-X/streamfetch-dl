import { constants } from 'node:fs';
import { access, chmod, stat } from 'node:fs/promises';
import path from 'node:path';
import { FfmpegNotFoundError, throwIfAborted } from '../errors.js';
import type { Logger } from '../types.js';
import { installFfmpeg, managedFfmpegPath } from './install.js';

export type FfmpegSource = 'option' | 'env' | 'ffmpeg-static' | 'path' | 'managed';

export interface ResolvedFfmpeg {
  path: string;
  source: FfmpegSource;
}

export const FFMPEG_ENV = 'STREAMFETCH_FFMPEG_PATH';

/** Restore executable permissions lost when node_modules is copied. */
export async function ensureExecutable(file: string): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
  } catch {
    return false;
  }
  if (process.platform === 'win32') return true;
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    try {
      await chmod(file, 0o755);
      await access(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
}

/** Honor PATHEXT when searching on Windows. */
export async function findOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir.replace(/^"(.*)"$/, '$1'), command + ext.toLowerCase());
      if (await ensureExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Optional installs may omit the package or its downloaded binary. */
export async function ffmpegStaticPath(): Promise<string | undefined> {
  try {
    const mod = (await import('ffmpeg-static')) as { default?: unknown };
    const value = mod.default;
    return typeof value === 'string' && value ? value : undefined;
  } catch {
    return undefined;
  }
}

export interface ResolveFfmpegOptions {
  /** Where the downloaded fallback copy lives (`<cacheDir>/bin`). `false` turns the download off. */
  cacheDir?: string | false | undefined;
  /** Download ffmpeg when nothing else is found. Default `true`. */
  autoInstall?: boolean | undefined;
  fetch?: typeof fetch | undefined;
  logger?: Logger | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * Resolve the explicit path, `STREAMFETCH_FFMPEG_PATH`, the bundled ffmpeg-static binary, ffmpeg on PATH, a copy
 * downloaded earlier, and finally download one (see install.ts).
 */
export async function resolveFfmpeg(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  options: ResolveFfmpegOptions = {},
): Promise<ResolvedFfmpeg> {
  if (explicit) {
    if (await ensureExecutable(explicit)) return { path: explicit, source: 'option' };
    throw new FfmpegNotFoundError(`ffmpegPath does not point to an executable: ${explicit}`);
  }
  const fromEnv = env[FFMPEG_ENV];
  if (fromEnv) {
    if (await ensureExecutable(fromEnv)) return { path: fromEnv, source: 'env' };
    throw new FfmpegNotFoundError(`${FFMPEG_ENV} does not point to an executable: ${fromEnv}`);
  }

  const bundled = await ffmpegStaticPath();
  if (bundled && (await ensureExecutable(bundled))) return { path: bundled, source: 'ffmpeg-static' };

  const onPath = await findOnPath('ffmpeg', env);
  if (onPath) return { path: onPath, source: 'path' };

  const canDownload = options.cacheDir !== false && options.autoInstall !== false;
  const earlier = managedFfmpegPath(options.cacheDir);
  if (options.cacheDir !== false && (await ensureExecutable(earlier)))
    return { path: earlier, source: 'managed' };

  let downloadFailure: Error | undefined;
  if (canDownload) {
    try {
      return { path: await installFfmpeg({ ...options, env }), source: 'managed' };
    } catch (error) {
      throwIfAborted(options.signal);
      downloadFailure = error as Error;
    }
  }

  const message = downloadFailure
    ? `ffmpeg was not found and could not be downloaded: ${downloadFailure.message}`
    : bundled
      ? `The bundled ffmpeg binary is missing (${bundled}); its download step probably did not run.`
      : 'ffmpeg not found: ffmpeg-static is not installed and no ffmpeg is on PATH.';
  throw new FfmpegNotFoundError(message, {
    details: { bundled },
    hint:
      `Set ${FFMPEG_ENV} to an ffmpeg executable, install ffmpeg on PATH, or run \`npm rebuild ffmpeg-static\` ` +
      '(behind a proxy set FFMPEG_BINARIES_URL to a mirror).' +
      (options.autoInstall === false ? ' Automatic download is off (ffmpegAutoInstall: false).' : ''),
    ...(downloadFailure ? { cause: downloadFailure } : {}),
  });
}
