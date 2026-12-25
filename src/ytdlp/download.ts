import { readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { NetworkError, YtDlpError, throwIfAborted, toAbortError } from '../errors.js';
import type { Logger } from '../types.js';
import { buildBaseArgs, type EngineConfig } from './args.js';
import { classifyFailure } from './failures.js';
import type { RawInfo } from './normalize.js';
import type { ResolvedYtDlp } from './resolve.js';
import { killTree, runYtDlp, spawnYtDlp, ytdlpEnv } from './run.js';
import { engineGate, needsUnpack } from './scratch.js';

const PROGRESS_PREFIX = 'TP';
const FILE_PREFIX = 'FP';
const PROGRESS_TEMPLATE = `download:${PROGRESS_PREFIX}%(progress)j`;

export interface YtDlpProgress {
  bytes: number;
  total?: number | undefined;
  speedBps?: number | undefined;
  etaSec?: number | undefined;
  status: string;
}

/** yt-dlp output templates give `%` a meaning; literal paths must double it. */
export function templateEscape(value: string): string {
  return value.replace(/%/g, '%%');
}

/** Parse one `TP{...}` progress line (see `--progress-template`). */
export function parseProgressLine(line: string): YtDlpProgress | undefined {
  if (!line.startsWith(PROGRESS_PREFIX + '{')) return undefined;
  try {
    const data = JSON.parse(line.slice(PROGRESS_PREFIX.length)) as Record<string, unknown>;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const total = n(data.total_bytes) ?? n(data.total_bytes_estimate);
    return {
      bytes: n(data.downloaded_bytes) ?? 0,
      total: total === undefined ? undefined : Math.round(total),
      speedBps: n(data.speed),
      etaSec: n(data.eta),
      status: typeof data.status === 'string' ? data.status : 'downloading',
    };
  } catch {
    return undefined;
  }
}

/**
 * An info dict reduced to one format. Selecting by `-f <id>` would break on ids containing yt-dlp's
 * selector syntax (`+`, `/`, `[`); a one-format dict with `-f all` never does.
 */
export function singleFormatInfo(raw: RawInfo, formatId: string): RawInfo {
  const formats = Array.isArray(raw.formats) ? (raw.formats as RawInfo[]) : undefined;
  const { requested_formats: _a, requested_downloads: _b, requested_subtitles: _c, ...rest } = raw;
  void _a;
  void _b;
  void _c;
  if (!formats) return rest;
  const format = formats.find((f) => f.format_id === formatId);
  if (!format) throw new YtDlpError(`Format ${formatId} is not in the extracted info.`);
  return { ...rest, formats: [format] };
}

export interface DownloadRunOptions {
  binary: ResolvedYtDlp;
  config: EngineConfig;
  /** Arguments after the shared base args. */
  args: string[];
  signal?: AbortSignal | undefined;
  logger: Logger;
  onProgress?: ((progress: YtDlpProgress) => void) | undefined;
  /** Retry hint from yt-dlp's own `Retrying (n/m)` lines. */
  onRetry?: ((reason: string) => void) | undefined;
}

export interface DownloadRunResult {
  /** Paths printed through the `FP` after-move print template, if any. */
  files: string[];
}

/** Run one yt-dlp download, streaming progress. Failures come back as typed streamfetch-dl errors. */
export async function runDownload(options: DownloadRunOptions): Promise<DownloadRunResult> {
  const { binary, config, logger } = options;
  const files: string[] = [];
  const args = [
    ...buildBaseArgs(config),
    '--newline',
    '--progress-template',
    PROGRESS_TEMPLATE,
    ...options.args,
  ];
  logger.debug(`yt-dlp ${binary.version}: ${options.args.filter((a) => !a.endsWith('.json')).join(' ')}`);
  const result = await runYtDlp({
    binary: binary.path,
    args,
    signal: options.signal,
    onStdoutLine: (line) => {
      const progress = parseProgressLine(line);
      if (progress) options.onProgress?.(progress);
      else if (line.startsWith(FILE_PREFIX)) files.push(line.slice(FILE_PREFIX.length));
      else logger.debug(`yt-dlp: ${line}`);
    },
    onStderrLine: (line) => {
      logger.debug(`yt-dlp: ${line}`);
      if (/Retrying \(\d+\/\d+\)/.test(line)) options.onRetry?.(line.replace(/^.*?Got error:\s*/, ''));
    },
  });
  throwIfAborted(options.signal);
  if (result.code !== 0) {
    throw classifyFailure(result.stderr, 'download');
  }
  return { files };
}

/** True when a failed download is worth retrying with freshly extracted URLs. */
export function isStaleDownloadError(error: unknown): boolean {
  const details = (error as { details?: Record<string, unknown> } | undefined)?.details;
  return details?.stale === true;
}

export interface SubtitleRun {
  binary: ResolvedYtDlp;
  config: EngineConfig;
  infoFile: string;
  dir: string;
  languages: string[];
  auto: boolean;
  signal?: AbortSignal | undefined;
  logger: Logger;
}

/** Fetch subtitles as SRT into `dir` (named `sub.<lang>.srt`). Missing languages are not an error. */
export async function downloadSubtitles(run: SubtitleRun): Promise<{ lang: string; file: string }[]> {
  const args = [
    ...buildBaseArgs(run.config),
    '--load-info-json',
    run.infoFile,
    '--skip-download',
    '--write-subs',
    ...(run.auto ? ['--write-auto-subs'] : []),
    '--sub-langs',
    run.languages.join(','),
    '--sub-format',
    'srt/vtt/best',
    '--convert-subs',
    'srt',
    '-o',
    `subtitle:${templateEscape(path.join(run.dir, 'sub'))}.%(ext)s`,
    '-o',
    `${templateEscape(path.join(run.dir, 'unused'))}.%(ext)s`,
    '--no-playlist',
  ];
  const result = await runYtDlp({ binary: run.binary.path, args, signal: run.signal });
  throwIfAborted(run.signal);
  if (result.code !== 0) throw classifyFailure(result.stderr, 'download');
  const found: { lang: string; file: string }[] = [];
  for (const name of await readdir(run.dir)) {
    const match = /^sub\.(.+)\.srt$/.exec(name);
    if (match) found.push({ lang: match[1] as string, file: path.join(run.dir, name) });
  }
  return found.sort((a, b) => a.lang.localeCompare(b.lang));
}

export interface StreamRun {
  binary: ResolvedYtDlp;
  config: EngineConfig;
  infoFile: string;
  signal?: AbortSignal | undefined;
  logger: Logger;
}

/** Pipe one format through yt-dlp's stdout. The stream errors with a typed error if yt-dlp fails. */
export function streamFormat(run: StreamRun): Readable {
  const args = [
    ...buildBaseArgs(run.config),
    '--load-info-json',
    run.infoFile,
    '-f',
    'all',
    '-o',
    '-',
    '--no-playlist',
    '--quiet',
    '--no-progress',
  ];
  const out = new PassThrough();
  void (async () => {
    let release: () => void;
    try {
      release = needsUnpack(run.binary.path) ? await engineGate.acquire(run.signal) : () => undefined;
    } catch (error) {
      out.destroy(error as Error);
      return;
    }
    if (out.destroyed) {
      release();
      return;
    }
    let child: ReturnType<typeof spawnYtDlp>;
    try {
      child = spawnYtDlp(run.binary.path, args, { env: ytdlpEnv() });
    } catch (cause) {
      release();
      out.destroy(new NetworkError(`Cannot run yt-dlp: ${(cause as Error).message}`, { cause }));
      return;
    }
    child.once('close', release);
    child.once('error', release);
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-16_384);
      run.logger.debug(`yt-dlp: ${chunk.trimEnd()}`);
    });
    child.stdout?.pipe(out, { end: false });
    child.on('error', (cause) =>
      out.destroy(new NetworkError(`Cannot run yt-dlp: ${cause.message}`, { cause })),
    );
    child.on('close', (code) => {
      if (code === 0) out.end();
      else if (run.signal?.aborted) out.destroy(toAbortError(run.signal));
      else out.destroy(classifyFailure(stderr, 'download'));
    });
    const stop = () => killTree(child);
    out.on('close', () => {
      if (child.exitCode === null) stop();
    });
    if (run.signal) {
      if (run.signal.aborted) stop();
      else run.signal.addEventListener('abort', stop, { once: true });
    }
  })();
  return out;
}

/** Write an info dict where yt-dlp can read it back. */
export async function writeInfoFile(file: string, info: RawInfo): Promise<string> {
  await writeFile(file, JSON.stringify(info), { mode: 0o600 });
  return file;
}

export async function fileExistsNonEmpty(file: string): Promise<boolean> {
  try {
    return (await stat(file)).size > 0;
  } catch {
    return false;
  }
}
