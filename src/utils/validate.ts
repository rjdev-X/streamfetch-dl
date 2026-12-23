import { InvalidArgumentError } from '../errors.js';
import type { DownloadOptions, StreamOptions } from '../types.js';

const TYPES = ['video', 'audio', 'image'];
const CONTAINERS = ['mp4', 'webm', 'mkv'];
const AUDIO_FORMATS = ['m4a', 'aac', 'opus', 'ogg', 'mp3', 'flac', 'wav', 'original'];
const ENGINES = ['auto', 'ytdlp', 'direct'];
const SUBTITLE_MODES = ['embed', 'file', 'both'];

function oneOf(name: string, value: unknown, allowed: readonly string[]): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new InvalidArgumentError(`Invalid ${name}: ${JSON.stringify(value)}. Use ${allowed.join(', ')}.`);
  }
}

function text(name: string, value: unknown): void {
  if (value !== undefined && typeof value !== 'string') {
    throw new InvalidArgumentError(`Invalid ${name}: expected text, got ${typeof value}.`);
  }
}

/** Fail early, with INVALID_ARGUMENT, for option values that cannot work (instead of a TypeError deep inside). */
export function assertDownloadOptions(options: DownloadOptions | StreamOptions | undefined): void {
  if (options === undefined) return;
  if (options === null || typeof options !== 'object') {
    throw new InvalidArgumentError('Options must be an object.');
  }
  const o = options as DownloadOptions & { audioBitrate?: unknown };
  oneOf('type', o.type, TYPES);
  oneOf('container', o.container, CONTAINERS);
  oneOf('audioFormat', o.audioFormat, AUDIO_FORMATS);
  oneOf('engine', o.engine, ENGINES);
  text('outputDir', o.outputDir);
  text('filename', o.filename);
  if (o.audioBitrate !== undefined && !/^\d{2,4}k?$/i.test(String(o.audioBitrate))) {
    throw new InvalidArgumentError(
      `Invalid audioBitrate: ${JSON.stringify(o.audioBitrate)}. Use a number of kilobits such as 128k or 320k.`,
    );
  }
  if (o.subtitles) oneOf('subtitles.mode', o.subtitles.mode, SUBTITLE_MODES);
}

/** The same checks for the options given to `new StreamFetch()` / `StreamFetch.create()`. */
export function assertClientOptions(options: { engine?: unknown } | undefined): void {
  if (options?.engine !== undefined) oneOf('engine', options.engine, ENGINES);
}
