import { access, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pc from 'picocolors';
import { InvalidArgumentError } from '../errors.js';
import type { DownloadImagesOptions, ImagesOptions } from '../StreamFetch.js';
import { StreamFetch } from '../StreamFetch.js';
import { formatBytes } from '../utils/bytes.js';
import { formatDuration, parseTime } from '../utils/time.js';
import { parseFlags, type CliSettings, type RawFlags } from './flags.js';
import { installInterruptHandler } from './interrupt.js';
import {
  EXIT,
  createStderrLogger,
  exitCodeFor,
  info as say,
  plural,
  printError,
  success,
  table,
  warn,
} from './output.js';
import { INIT_EXAMPLE, INIT_SERVER } from './templates.js';
import { makeScratchDir } from '../ytdlp/scratch.js';

type Value = string | number | undefined;

export interface ToolFlags extends RawFlags {
  range?: string;
  limit?: Value;
  sleep?: Value;
  duration?: Value;
  fps?: Value;
  width?: Value;
  loop?: Value;
  at?: Value;
  to?: string;
  manifests?: boolean;
  depth?: Value;
  items?: string;
  force?: boolean;
}

function number(value: Value, name: string, min: number, max: number): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max)
    throw new InvalidArgumentError(`--${name} must be a number from ${min} to ${max}.`);
  return n;
}

/** Create the engine, run one task with Ctrl+C support, close everything and map errors to exit codes. */
async function withClient(
  flags: ToolFlags,
  task: (yt: StreamFetch, settings: CliSettings, signal: AbortSignal) => Promise<number>,
  /** False for work that never touches a site's login (gif, frame, convert): the cookie server is not even contacted. */
  needsSession = true,
): Promise<number> {
  const controller = new AbortController();
  const remove = installInterruptHandler(controller);
  let yt: StreamFetch | undefined;
  try {
    const settings = parseFlags(flags);
    if (!needsSession && !flags.cookies) settings.instance.cookies = false;
    yt = await StreamFetch.create({
      ...settings.instance,
      logger: createStderrLogger(Boolean(flags.verbose)),
    });
    return await task(yt, settings, controller.signal);
  } catch (error) {
    printError(error, Boolean(flags.verbose));
    return exitCodeFor(error);
  } finally {
    remove();
    await yt?.close();
  }
}

const requireArg = (value: string | undefined, usage: string): string => {
  if (!value) throw new InvalidArgumentError('Missing argument.', { hint: `Usage: ${usage}` });
  return value;
};

// ───────────────────────────── pictures (gallery-dl) ─────────────────────────────

function galleryOptions(flags: ToolFlags, signal: AbortSignal): ImagesOptions {
  const limit = number(flags.limit, 'limit', 1, 100_000);
  const sleep = number(flags.sleep, 'sleep', 0, 600);
  return {
    signal,
    ...(flags.range ? { range: String(flags.range) } : {}),
    ...(limit !== undefined ? { limit: Math.floor(limit) } : {}),
    ...(sleep !== undefined ? { sleep } : {}),
    ...(typeof flags.cookies === 'string' && flags.cookies ? { cookiesFile: flags.cookies } : {}),
    ...(typeof flags.cookiesFromBrowser === 'string' && flags.cookiesFromBrowser
      ? { cookiesFromBrowser: flags.cookiesFromBrowser }
      : {}),
  };
}

async function saveGallery(yt: StreamFetch, url: string, options: DownloadImagesOptions): Promise<number> {
  const result = await yt.downloadImages(url, {
    ...options,
    onFile: (file) => process.stderr.write(`${pc.green('✔')} ${pc.dim(path.basename(file))}\n`),
  });
  for (const file of result.files) process.stdout.write(`${file}\n`);
  const saved = result.files.length;
  const there = result.skipped.length;
  const summary =
    saved === 0 && there > 0
      ? `Nothing new: ${plural(there, 'picture')} already in ${result.dir}`
      : `Saved ${plural(saved, 'picture')}${there ? `, ${there} already there` : ''} in ${result.dir}`;
  (saved || there ? success : warn)(summary);
  if (result.source === 'thumbnail') {
    warn('gallery-dl cannot be used for this link here, so only the one picture yt-dlp found was saved.');
  }
  return EXIT.OK;
}

/** Used by the normal download command when yt-dlp does not know a link: hand it to gallery-dl. */
export async function downloadGalleries(
  yt: StreamFetch,
  galleries: { url: string; error: unknown; pictures?: boolean }[],
  flags: RawFlags,
  settings: CliSettings,
  signal: AbortSignal,
  listOnly: boolean,
): Promise<number> {
  let code: number = EXIT.OK;
  for (const { url, error: original, pictures } of galleries) {
    try {
      const options = galleryOptions(flags, signal);
      if (listOnly) {
        const list = await yt.images(url, options);
        if (settings.json) process.stdout.write(`${JSON.stringify(stripRaw(list), null, 2)}\n`);
        else process.stdout.write(`${renderImageList(list)}\n`);
        continue;
      }
      say(
        pc.dim(
          pictures
            ? 'This link holds pictures: saving them with gallery-dl…'
            : 'yt-dlp does not know this link; trying gallery-dl for pictures…',
        ),
      );
      await saveGallery(yt, url, {
        ...options,
        ...(settings.download.outputDir ? { outputDir: settings.download.outputDir } : {}),
        ...(settings.download.overwrite ? { overwrite: true } : {}),
      });
    } catch (error) {
      // gallery-dl does not know it either: the first error (the one about yt-dlp) is the useful one.
      const unknown = (error as { code?: string }).code === 'UNSUPPORTED_URL';
      printError(unknown ? original : error, settings.verbose);
      code = exitCodeFor(unknown ? original : error);
    }
  }
  return code;
}

function stripRaw(list: Awaited<ReturnType<StreamFetch['images']>>) {
  return { ...list, items: list.items.map(({ raw: _raw, ...item }) => item) };
}

function renderImageList(list: Awaited<ReturnType<StreamFetch['images']>>): string {
  if (list.items.length === 0) return pc.dim('No pictures found.');
  const rows = list.items.map((item) => [
    pc.dim(String(item.index).padStart(3)),
    item.width && item.height ? `${item.width}x${item.height}` : '',
    item.extension,
    item.filename,
    pc.dim(item.url),
  ]);
  const head = [list.category, list.subcategory].filter(Boolean).join(' / ');
  return `${head ? `${pc.bold(head)} ${pc.dim(`· ${plural(list.items.length, 'picture')}`)}\n` : ''}${table(rows)}`;
}

export function runImages(url: string | undefined, flags: ToolFlags): Promise<number> {
  return withClient(flags, async (yt, settings, signal) => {
    const link = requireArg(url, 'streamfetch-dl images <url> [--list] [--range 1-10] [-o ./pics]');
    const options = galleryOptions(flags, signal);
    if (flags.list || flags.json) {
      const list = await yt.images(link, options);
      process.stdout.write(
        flags.json ? `${JSON.stringify(stripRaw(list), null, 2)}\n` : `${renderImageList(list)}\n`,
      );
      return EXIT.OK;
    }
    return saveGallery(yt, link, {
      ...options,
      ...(settings.download.outputDir ? { outputDir: settings.download.outputDir } : {}),
      ...(settings.download.filename ? { filename: settings.download.filename } : {}),
      ...(settings.download.overwrite ? { overwrite: true } : {}),
    });
  });
}

// ───────────────────────────── gif / frame / convert (ffmpeg) ─────────────────────────────

const isLink = (value: string): boolean => /^https?:\/\//i.test(value);

/** A local file, or a link whose video is downloaded (only the part that is needed) into a temporary folder. */
async function localVideo(
  yt: StreamFetch,
  input: string,
  window: { start: number; length?: number },
  signal: AbortSignal,
): Promise<{ file: string; offset: number; cleanup: () => Promise<void>; fromLink: boolean }> {
  if (!isLink(input)) {
    const file = path.resolve(input);
    if (
      !(await stat(file).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      throw new InvalidArgumentError(`File not found: ${input}`);
    return { file, offset: 0, cleanup: async () => undefined, fromLink: false };
  }
  const dir = await makeScratchDir('streamfetch-');
  const pre = Math.max(0, window.start - 2);
  say(pc.dim('Downloading the video first…'));
  const downloaded = await yt.download(input, {
    type: 'video',
    quality: '720p',
    outputDir: dir,
    signal,
    ...(window.start > 0 || window.length !== undefined
      ? {
          range: {
            start: pre,
            ...(window.length !== undefined ? { end: window.start + window.length + 2 } : {}),
          },
        }
      : {}),
  });
  return {
    file: downloaded.path,
    offset: pre,
    cleanup: () => rm(dir, { recursive: true, force: true }),
    fromLink: true,
  };
}

function outputFor(flags: ToolFlags, file: string, fromLink: boolean, extension: string): string | undefined {
  if (typeof flags.output === 'string' && flags.output) {
    // `-o` is a file name here, or a folder when it has no extension.
    return path.extname(flags.output)
      ? flags.output
      : path.join(flags.output, `${path.basename(file, path.extname(file))}.${extension}`);
  }
  return fromLink
    ? path.join(process.cwd(), `${path.basename(file, path.extname(file))}.${extension}`)
    : undefined;
}

export function runGif(input: string | undefined, flags: ToolFlags): Promise<number> {
  return withClient(
    flags,
    async (yt, _settings, signal) => {
      const source = requireArg(
        input,
        'streamfetch-dl gif <video file or link> [--start 1:30] [--duration 5] [--fps 12] [--width 480]',
      );
      const start = flags.start === undefined ? 0 : parseTime(String(flags.start));
      const duration =
        flags.duration !== undefined
          ? number(flags.duration, 'duration', 0.1, 600)
          : flags.end !== undefined
            ? Math.max(0.1, parseTime(String(flags.end)) - start)
            : undefined;
      const video = await localVideo(
        yt,
        source,
        { start, ...(duration !== undefined ? { length: duration } : {}) },
        signal,
      );
      try {
        const output = outputFor(flags, video.file, video.fromLink, 'gif');
        const fps = number(flags.fps, 'fps', 1, 30);
        const width = number(flags.width, 'width', 16, 4096);
        const loop = flags.loop === undefined ? undefined : Number(flags.loop);
        const result = await yt.makeGif(video.file, {
          start: start - video.offset,
          ...(duration !== undefined ? { duration } : {}),
          ...(fps !== undefined ? { fps } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(loop !== undefined ? { loop } : {}),
          ...(output ? { output } : {}),
          ...(flags.overwrite ? { overwrite: true } : {}),
          signal,
        });
        success(`GIF saved (${formatBytes(result.sizeBytes)})`);
        process.stdout.write(`${result.path}\n`);
        return EXIT.OK;
      } finally {
        await video.cleanup();
      }
    },
    false,
  );
}

export function runFrame(input: string | undefined, allFlags: ToolFlags): Promise<number> {
  // `--quality` is a picture quality (1-100) here, not the video quality the shared flag parser expects.
  const { quality: pictureQuality, ...flags } = allFlags;
  return withClient(
    flags,
    async (yt, _settings, signal) => {
      const source = requireArg(
        input,
        'streamfetch-dl frame <video file or link> [--at 1:30] [--format jpg|png|webp] [--width 1280]',
      );
      const at = flags.at === undefined ? 0 : parseTime(String(flags.at));
      const format = String(flags.to ?? 'jpg');
      const video = await localVideo(yt, source, { start: at, length: 1 }, signal);
      try {
        const output = outputFor(flags, video.file, video.fromLink, format === 'jpeg' ? 'jpg' : format);
        const width = number(flags.width, 'width', 16, 8192);
        const quality = number(pictureQuality, 'quality', 1, 100);
        const result = await yt.extractFrame(video.file, {
          at: at - video.offset,
          format: format as 'jpg',
          ...(width !== undefined ? { width } : {}),
          ...(quality !== undefined ? { quality } : {}),
          ...(output ? { output } : {}),
          ...(flags.overwrite ? { overwrite: true } : {}),
          signal,
        });
        success(`Picture saved (${formatBytes(result.sizeBytes)})`);
        process.stdout.write(`${result.path}\n`);
        return EXIT.OK;
      } finally {
        await video.cleanup();
      }
    },
    isLink(input ?? ''),
  );
}

export function runConvert(input: string | undefined, allFlags: ToolFlags): Promise<number> {
  const { quality: pictureQuality, ...flags } = allFlags;
  return withClient(
    flags,
    async (yt, _settings, signal) => {
      const source = requireArg(
        input,
        'streamfetch-dl convert <picture> --to jpg|png|webp|gif|bmp [--width 1280] [--quality 90]',
      );
      if (!flags.to)
        throw new InvalidArgumentError('Missing --to.', {
          hint: 'Example: streamfetch-dl convert photo.png --to webp',
        });
      const file = path.resolve(source);
      if (
        !(await stat(file).then(
          (s) => s.isFile(),
          () => false,
        ))
      )
        throw new InvalidArgumentError(`File not found: ${source}`);
      const width = number(flags.width, 'width', 16, 8192);
      const quality = number(pictureQuality, 'quality', 1, 100);
      const target = String(flags.to).toLowerCase().replace(/^\./, '');
      const output =
        typeof flags.output === 'string' && flags.output
          ? path.extname(flags.output)
            ? flags.output
            : path.join(
                flags.output,
                `${path.basename(file, path.extname(file))}.${target === 'jpeg' ? 'jpg' : target}`,
              )
          : undefined;
      const result = await yt.convertImage(file, {
        format: String(flags.to) as 'jpg',
        ...(width !== undefined ? { width } : {}),
        ...(quality !== undefined ? { quality } : {}),
        ...(output ? { output } : {}),
        ...(flags.overwrite ? { overwrite: true } : {}),
        signal,
      });
      success(`Saved (${formatBytes(result.sizeBytes)})`);
      process.stdout.write(`${result.path}\n`);
      return EXIT.OK;
    },
    isLink(input ?? ''),
  );
}

// ───────────────────────────── links / tree ─────────────────────────────

export function runLinks(url: string | undefined, flags: ToolFlags): Promise<number> {
  return withClient(
    flags,
    async (yt, _settings, signal) => {
      const link = requireArg(url, 'streamfetch-dl links <url> [--manifests] [--json]');
      const result = await yt.getLinks(link, { manifests: Boolean(flags.manifests), signal });
      if (flags.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return EXIT.OK;
      }
      const section = (title: string, items: typeof result.video) => {
        if (!items.length) return '';
        const rows = items.map((l) => [
          pc.cyan(l.label),
          l.container,
          l.bitrate ? `${Math.round(l.bitrate / 1000)}k` : '',
          l.sizeBytes ? formatBytes(l.sizeBytes) : '',
          l.url,
        ]);
        return `${pc.bold(title)}\n${table(rows)}`;
      };
      const blocks = [
        `${pc.bold(result.title)} ${pc.dim(`· ${formatDuration(result.durationSec)}`)}`,
        section('Picture + sound', result.combined),
        section('Picture only', result.video),
        section('Sound only', result.audio),
        section('Pictures', result.images),
        section('Playlists (HLS/DASH)', result.manifests),
        !flags.manifests &&
        !result.combined.length &&
        !result.video.length &&
        !result.audio.length &&
        !result.images.length
          ? pc.yellow(
              'No direct file links: this page streams through playlists. Add --manifests to list them.',
            )
          : '',
        pc.dim(result.note),
      ].filter(Boolean);
      process.stdout.write(`${blocks.join('\n\n')}\n`);
      return EXIT.OK;
    },
    false,
  );
}

type Node = Awaited<ReturnType<StreamFetch['extract']>>['root'];

function renderNode(node: Node, prefix = '', last = true, top = true): string[] {
  const branch = top ? '' : last ? '└─ ' : '├─ ';
  if (node.kind === 'media') {
    const time = node.durationSec ? pc.dim(` ${formatDuration(node.durationSec)}`) : '';
    return [`${prefix}${branch}${node.title}${time}`];
  }
  const count = node.count !== undefined ? pc.dim(` (${node.count})`) : '';
  const state = node.loaded ? '' : pc.dim(' …not opened (use --depth)');
  const lines = [
    `${prefix}${branch}${pc.bold(pc.cyan(`${node.title}`))} ${pc.dim(`[${node.type}]`)}${count}${state}`,
  ];
  const childPrefix = top ? '' : prefix + (last ? '   ' : '│  ');
  node.entries.forEach((child, i) =>
    lines.push(...renderNode(child, childPrefix, i === node.entries.length - 1, false)),
  );
  return lines;
}

export function runTree(url: string | undefined, flags: ToolFlags): Promise<number> {
  return withClient(flags, async (yt, _settings, signal) => {
    const link = requireArg(url, 'streamfetch-dl tree <url> [--depth 0-3] [--items 1:10] [--json]');
    const depth = number(flags.depth, 'depth', 0, 3);
    const tree = await yt.extract(link, {
      signal,
      ...(depth !== undefined ? { depth } : {}),
      ...(flags.items ? { items: String(flags.items) } : {}),
    });
    if (flags.json) process.stdout.write(`${JSON.stringify(tree, null, 2)}\n`);
    else {
      process.stdout.write(`${renderNode(tree.root).join('\n')}\n`);
      say(pc.dim(`${plural(tree.totals.media, 'item')} in ${plural(tree.totals.groups, 'group')}`));
    }
    return EXIT.OK;
  });
}

// ───────────────────────────── init ─────────────────────────────

/** Write ready-to-run example files into a project. */
export async function runInit(dir: string | undefined, flags: ToolFlags): Promise<number> {
  try {
    const target = path.resolve(dir ?? '.');
    await mkdir(target, { recursive: true });
    const files: [string, string][] = [
      ['streamfetch-example.mjs', INIT_EXAMPLE],
      ['streamfetch-server.mjs', INIT_SERVER],
    ];
    for (const [name, content] of files) {
      const file = path.join(target, name);
      if (
        !flags.force &&
        (await access(file).then(
          () => true,
          () => false,
        ))
      ) {
        warn(`${name} already exists (use --force to replace it)`);
        continue;
      }
      await writeFile(file, content);
      success(`Created ${path.relative(process.cwd(), file) || name}`);
    }
    say(
      `\n${pc.bold('Next steps')}\n  1. ${pc.cyan('npm install streamfetch-dl')}\n  2. ${pc.cyan('node streamfetch-example.mjs')}   ${pc.dim('(downloads a sample and shows the API)')}\n  3. ${pc.cyan('node streamfetch-server.mjs')}    ${pc.dim('(a ready HTTP API on http://localhost:3000)')}`,
    );
    return EXIT.OK;
  } catch (error) {
    printError(error, Boolean(flags.verbose));
    return exitCodeFor(error);
  }
}
