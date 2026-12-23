import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { FileExistsError, InvalidArgumentError, isStreamFetchError } from '../errors.js';
import { runFfmpeg } from '../ffmpeg/run.js';
import { pathExists } from '../utils/fs.js';
import { parseTime, toFfmpegTime } from '../utils/time.js';

export type ImageFormat = 'jpg' | 'png' | 'webp' | 'gif' | 'bmp';

const IMAGE_FORMATS: ReadonlySet<string> = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);

export interface ImageToolResult {
  path: string;
  sizeBytes: number;
}

interface CommonOptions {
  /** Where to write. Default: next to the input, with the new extension. */
  output?: string | undefined;
  overwrite?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface GifOptions extends CommonOptions {
  /** Where the clip starts: seconds or `1:30`. Default 0. */
  start?: number | string | undefined;
  /** Length of the clip in seconds. Default 5. */
  duration?: number | undefined;
  /** Frames per second, 1-30. Default 12. */
  fps?: number | undefined;
  /** Width in pixels (never enlarged). Default 480. */
  width?: number | undefined;
  /** 0 = loop forever (default), -1 = play once. */
  loop?: number | undefined;
  onProgress?: ((percent: number) => void) | undefined;
}

export interface FrameOptions extends CommonOptions {
  /** Moment to capture: seconds or `1:30`. Default 0. */
  at?: number | string | undefined;
  format?: ImageFormat | undefined;
  width?: number | undefined;
  /** 1-100, for jpg and webp. Default 90. */
  quality?: number | undefined;
}

export interface ConvertImageOptions extends CommonOptions {
  format: ImageFormat | 'jpeg';
  /** Resize to this width (aspect ratio kept, never enlarged). */
  width?: number | undefined;
  /** 1-100, for jpg and webp. Default 90. */
  quality?: number | undefined;
}

function positive(name: string, value: number | undefined, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value <= 0 || value > max) {
    throw new InvalidArgumentError(`${name} must be a number between 1 and ${max}.`);
  }
  return Math.round(value);
}

function normalizeFormat(format: string): ImageFormat {
  const value = format.toLowerCase().replace(/^\./, '');
  if (!IMAGE_FORMATS.has(value)) {
    throw new InvalidArgumentError(`Unsupported image format "${format}". Use jpg, png, webp, gif or bmp.`);
  }
  return value === 'jpeg' ? 'jpg' : (value as ImageFormat);
}

const scaleFilter = (width: number | undefined, flags = ''): string | undefined =>
  width ? `scale=w='min(${width},iw)':h=-2${flags}` : undefined;

/** `-q:v` for mjpeg: 2 = best, 31 = worst. */
const jpegQuality = (quality: number): string =>
  String(Math.max(2, Math.min(31, Math.round(31 - quality * 0.29))));

/**
 * Where the picture goes, plus a hidden file next to it that ffmpeg writes first. Writing aside and renaming means a
 * failed run leaves nothing behind, and `output` may be the input itself (with `overwrite`).
 */
async function prepareOutput(
  input: string,
  options: CommonOptions,
  ext: string,
): Promise<{ output: string; temp: string }> {
  const name = `${path.basename(input, path.extname(input))}.${ext}`;
  let output = options.output ? path.resolve(options.output) : path.join(path.dirname(input), name);
  if (options.output) {
    const isFolder =
      /[\\/]$/.test(options.output) ||
      (await stat(output).then(
        (s) => s.isDirectory(),
        () => false,
      ));
    if (isFolder) output = path.join(output, name);
  }
  if (path.resolve(input) === output && !options.overwrite) {
    throw new InvalidArgumentError('The output file must differ from the input file.', {
      hint: 'Give another name with output, or pass overwrite: true (--overwrite) to replace the original.',
    });
  }
  if (!options.overwrite && (await pathExists(output))) throw new FileExistsError(output);
  await mkdir(path.dirname(output), { recursive: true });
  const temp = path.join(
    path.dirname(output),
    `.${path.basename(output, `.${ext}`)}.${process.pid}-${Date.now().toString(36)}.part.${ext}`,
  );
  return { output, temp };
}

/** Run ffmpeg into the hidden file, then move it into place; nothing is left behind when it fails or is empty. */
async function produce(
  input: string,
  options: CommonOptions,
  ext: string,
  run: (file: string) => Promise<unknown>,
  emptyHint: string,
): Promise<ImageToolResult> {
  const { output, temp } = await prepareOutput(input, options, ext);
  try {
    const sizeOf = () =>
      stat(temp).then(
        (s) => s.size,
        () => 0,
      );
    try {
      await run(temp);
    } catch (error) {
      // ffmpeg gives up with a bare exit code when there is nothing to encode; say why instead.
      if (isStreamFetchError(error, 'FFMPEG_FAILED') && (await sizeOf()) === 0) {
        throw new InvalidArgumentError(`Nothing was saved: ${emptyHint}`, { cause: error });
      }
      throw error;
    }
    if ((await sizeOf()) === 0) throw new InvalidArgumentError(`Nothing was saved: ${emptyHint}`);
    await rename(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
  return result(output);
}

async function result(file: string): Promise<ImageToolResult> {
  return { path: file, sizeBytes: (await stat(file)).size };
}

/** Turn a part of any video into a small, looping GIF (two-pass palette for clean colours). */
export async function videoToGif(
  ffmpeg: string,
  input: string,
  options: GifOptions = {},
): Promise<ImageToolResult> {
  const fps = positive('fps', options.fps ?? 12, 30)!;
  const width = positive('width', options.width ?? 480, 4096)!;
  const duration = positive('duration', options.duration ?? 5, 600)!;
  const start = options.start === undefined ? 0 : parseTime(options.start);
  const filter =
    `fps=${fps},${scaleFilter(width, ':flags=lanczos')},split[a][b];` +
    `[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5`;
  return produce(
    input,
    options,
    'gif',
    (output) =>
      runFfmpeg(
        ffmpeg,
        [
          ...(start > 0 ? ['-ss', toFfmpegTime(start)] : []),
          '-t',
          String(duration),
          '-i',
          input,
          '-an',
          '-vf',
          filter,
          '-loop',
          String(options.loop ?? 0),
          '-y',
          output,
        ],
        {
          durationSec: duration,
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.onProgress ? { onProgress: (percent: number) => options.onProgress?.(percent) } : {}),
        },
      ),
    'the video ends before the start time you asked for.',
  );
}

/** Save one still picture from a video. */
export async function extractFrame(
  ffmpeg: string,
  input: string,
  options: FrameOptions = {},
): Promise<ImageToolResult> {
  const format = normalizeFormat(options.format ?? 'jpg');
  const at = options.at === undefined ? 0 : parseTime(options.at);
  const width = positive('width', options.width, 8192);
  const quality = positive('quality', options.quality ?? 90, 100)!;
  const filter = scaleFilter(width, ':flags=lanczos');
  return produce(
    input,
    options,
    format,
    (output) =>
      runFfmpeg(
        ffmpeg,
        [
          ...(at > 0 ? ['-ss', toFfmpegTime(at)] : []),
          '-i',
          input,
          '-frames:v',
          '1',
          ...(filter ? ['-vf', filter] : []),
          ...(format === 'jpg' ? ['-q:v', jpegQuality(quality)] : []),
          ...(format === 'webp' ? ['-quality', String(quality)] : []),
          '-y',
          output,
        ],
        { signal: options.signal },
      ),
    'the video ends before the time you asked for.',
  );
}

/** Convert or resize a picture (jpg, png, webp, gif, bmp). */
export async function convertImage(
  ffmpeg: string,
  input: string,
  options: ConvertImageOptions,
): Promise<ImageToolResult> {
  const format = normalizeFormat(options.format);
  const width = positive('width', options.width, 16384);
  const quality = positive('quality', options.quality ?? 90, 100)!;
  const filter = scaleFilter(width, ':flags=lanczos');
  return produce(
    input,
    options,
    format,
    (output) =>
      runFfmpeg(
        ffmpeg,
        [
          '-i',
          input,
          ...(filter ? ['-vf', filter] : []),
          ...(format === 'jpg' ? ['-q:v', jpegQuality(quality), '-pix_fmt', 'yuvj420p'] : []),
          ...(format === 'webp' ? ['-quality', String(quality)] : []),
          ...(format === 'gif' ? ['-loop', '0'] : []),
          '-frames:v',
          format === 'gif' ? '1000' : '1',
          '-y',
          output,
        ],
        { signal: options.signal },
      ),
    'ffmpeg wrote an empty picture.',
  );
}
