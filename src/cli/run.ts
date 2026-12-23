import path from 'node:path';
import pc from 'picocolors';
import { runQueue } from '../download/queue.js';
import { InvalidArgumentError, isAbortLike, NoSuitableFormatError, UnsupportedUrlError } from '../errors.js';
import { StreamFetch } from '../StreamFetch.js';
import type { DownloadOptions, DownloadResult, PlaylistInfo, VideoInfo } from '../types.js';
import { formatBytes } from '../utils/bytes.js';
import { formatDuration } from '../utils/time.js';
import { parseFlags, type CliSettings, type RawFlags } from './flags.js';
import { downloadGalleries } from './images.js';
import { installInterruptHandler } from './interrupt.js';
import {
  EXIT,
  createStderrLogger,
  exitCodeFor,
  info as say,
  isInteractiveTerminal,
  plural,
  printError,
  success,
  warn,
} from './output.js';
import { createBarView, createLineView, type ProgressView } from './progress.js';
import { infoToJson, renderFormatList, renderPlaylist, summaryLine } from './render.js';
import { askUrl, chooseBatchOptions, chooseDownloadOptions, offerOpenFolder, prompts } from './wizard.js';

interface VideoTarget {
  url: string;
  /** Already extracted while resolving the link; reused to avoid a second extraction. */
  info?: VideoInfo;
}

interface Targets {
  videos: VideoTarget[];
  playlists: PlaylistInfo[];
  /**
   * Links for gallery-dl: ones yt-dlp does not know (picture galleries), and posts that hold pictures and no video
   * (`pictures: true`, e.g. a Pinterest pin or an Instagram photo post). The error that led here is kept.
   */
  galleries: { url: string; error: unknown; pictures?: boolean }[];
  /** Links that could not be read when several were given; the others still download. */
  failed: { url: string; error: unknown }[];
}

async function resolveTargets(
  yt: StreamFetch,
  urls: string[],
  settings: CliSettings,
  signal: AbortSignal,
): Promise<Targets> {
  const targets: Targets = { videos: [], playlists: [], galleries: [], failed: [] };
  const seen = new Set<string>();
  const add = (video: VideoTarget) => {
    if (seen.has(video.url)) return;
    seen.add(video.url);
    targets.videos.push(video);
  };
  for (const url of urls) {
    let resolved: Awaited<ReturnType<StreamFetch['resolve']>>;
    try {
      resolved = await yt.resolve(url, {
        signal,
        playlist: settings.playlist,
        ...(settings.playlistItems ? { items: settings.playlistItems } : {}),
      });
    } catch (error) {
      const unknownToYtDlp = error instanceof UnsupportedUrlError || error instanceof NoSuitableFormatError;
      if (unknownToYtDlp && settings.gallery && /^https?:\/\//i.test(url)) {
        targets.galleries.push({ url, error });
        continue;
      }
      // One bad link must not stop the others; with a single link the error is the answer.
      if (urls.length > 1 && !signal.aborted && !isAbortLike(error)) {
        targets.failed.push({ url, error });
        continue;
      }
      throw error;
    }
    const web = /^https?:\/\//i.test(url);
    if (resolved.kind === 'video' && resolved.info.pictureOnly && web && settings.gallery) {
      const error = new NoSuitableFormatError('This link has no video or audio, only pictures.');
      targets.galleries.push({ url, error, pictures: true });
      continue;
    }
    if (resolved.kind === 'playlist' && resolved.playlist.hasPictures && web && settings.gallery) {
      const error = new NoSuitableFormatError('This post holds pictures, not only videos.');
      targets.galleries.push({ url, error, pictures: true });
      continue;
    }
    if (resolved.kind === 'video') add({ url: resolved.info.url || url, info: resolved.info });
    else {
      targets.playlists.push(resolved.playlist);
      for (const entry of resolved.playlist.entries) add({ url: entry.url });
    }
  }
  return targets;
}

/** Print the links that could not be read (several links were given) and return the exit code for them. */
function reportUnreadable(failed: Targets['failed'], verbose: boolean): number {
  for (const { url, error } of failed) {
    process.stderr.write(`${pc.red('✖')} ${url}\n`);
    printError(error, verbose);
  }
  return failed.length ? exitCodeFor(failed[0]?.error) : EXIT.OK;
}

async function withSpinner<T>(
  interactive: boolean,
  message: string,
  task: () => Promise<T>,
  done: (result: T) => string = () => message.replace(/…$/, ''),
): Promise<T> {
  if (!interactive) return task();
  const spin = prompts.spinner();
  spin.start(message);
  try {
    const result = await task();
    spin.stop(done(result));
    return result;
  } catch (error) {
    spin.error('Failed');
    throw error;
  }
}

function describeResult(result: DownloadResult): string {
  const tracks = [
    result.video
      ? `${result.video.qualityLabel ?? (result.video.height ? `${result.video.height}p` : '')} ${result.video.vcodec?.split('.')[0] ?? ''}`.trim()
      : '',
    result.audio && (result.audio.avgBitrate ?? result.audio.bitrate)
      ? `${Math.round((result.audio.avgBitrate ?? result.audio.bitrate) / 1000)}k ${result.audio.acodec?.split('.')[0] ?? ''}`.trim()
      : '',
  ].filter(Boolean);
  return `${pc.bold(result.path)} ${pc.dim(`(${formatBytes(result.sizeBytes)}${tracks.length ? `, ${tracks.join(' + ')}` : ''})`)}`;
}

export async function runDownloadCommand(urls: string[], raw: RawFlags): Promise<number> {
  const settings = parseFlags(raw);
  const interactive = isInteractiveTerminal() && !settings.json && !settings.list && !settings.yes;
  const controller = new AbortController();
  const removeHandler = installInterruptHandler(controller);
  const { signal } = controller;
  let yt: StreamFetch | undefined;

  try {
    if (urls.length === 0) {
      if (!interactive) {
        throw new InvalidArgumentError('Missing video URL.', {
          hint: 'Usage: streamfetch-dl <url> [options]. Run `streamfetch-dl` in a terminal for the interactive wizard.',
        });
      }
      prompts.intro(pc.inverse(' streamfetch-dl '));
      urls = [await askUrl()];
    }

    yt = await StreamFetch.create({ ...settings.instance, logger: createStderrLogger(settings.verbose) });
    const engine = yt;
    if (settings.raw) {
      for (const url of urls)
        process.stdout.write(`${JSON.stringify(await engine.getRawInfo(url, { signal }), null, 2)}\n`);
      return EXIT.OK;
    }
    const targets = await withSpinner(
      interactive,
      'Reading link…',
      () => resolveTargets(engine, urls, settings, signal),
      (found) =>
        found.galleries.length > 0 && found.videos.length === 0
          ? plural(found.galleries.length, 'picture post')
          : plural(found.videos.length, 'video'),
    );

    const unreadable = reportUnreadable(targets.failed, settings.verbose);
    if (settings.json || settings.list) {
      const code =
        targets.videos.length || targets.playlists.length
          ? await inspect(engine, targets, urls, settings, signal)
          : EXIT.OK;
      const galleryCode = await downloadGalleries(engine, targets.galleries, raw, settings, signal, true);
      return code || galleryCode || unreadable;
    }
    if (targets.videos.length === 0 && targets.galleries.length === 0) {
      if (targets.failed.length > 0) return unreadable;
      throw new InvalidArgumentError('Nothing to download: the playlist is empty.');
    }
    let code: number = EXIT.OK;
    if (targets.videos.length === 1 && targets.playlists.length === 0) {
      code = await downloadSingle(engine, targets.videos[0] as VideoTarget, settings, interactive, signal);
    } else if (targets.videos.length > 0) {
      code = await downloadBatch(engine, targets, settings, interactive, signal);
    }
    const galleryCode = await downloadGalleries(engine, targets.galleries, raw, settings, signal, false);
    return code || galleryCode || unreadable;
  } catch (error) {
    printError(error, settings.verbose);
    return exitCodeFor(error);
  } finally {
    removeHandler();
    await yt?.close();
  }
}

async function inspect(
  yt: StreamFetch,
  targets: Targets,
  urls: string[],
  settings: CliSettings,
  signal: AbortSignal,
): Promise<number> {
  const playlistUrls = new Set(targets.playlists.flatMap((p) => p.entries.map((e) => e.url)));
  const loose = targets.videos.filter((v) => !playlistUrls.has(v.url));
  const infos: VideoInfo[] = [];
  for (const video of loose) infos.push(video.info ?? (await yt.getInfo(video.url, { signal })));

  if (settings.json) {
    const items: unknown[] = [...targets.playlists, ...infos];
    process.stdout.write(
      `${items.length === 1 && urls.length === 1 ? infoToJsonValue(items[0]) : JSON.stringify(items, null, 2)}\n`,
    );
    return EXIT.OK;
  }
  const blocks = [...targets.playlists.map(renderPlaylist), ...infos.map(renderFormatList)];
  process.stdout.write(`${blocks.join('\n\n')}\n`);
  return EXIT.OK;
}

function infoToJsonValue(item: unknown): string {
  return item && typeof item === 'object' && 'formats' in item
    ? infoToJson(item as VideoInfo)
    : JSON.stringify(item, null, 2);
}

/** `--all-formats`, `--format-ids`, `--thumbnails`: save originals/images instead of a merged download. */
async function runAction(
  yt: StreamFetch,
  info: VideoInfo,
  settings: CliSettings,
  signal: AbortSignal,
  view: ProgressView,
): Promise<{ paths: string[]; failed: unknown[] }> {
  const action = settings.action as NonNullable<CliSettings['action']>;
  const base = settings.download;
  if (action.kind === 'thumbnails') {
    const saved = await yt.downloadThumbnails(info, {
      all: action.all,
      ...(base.outputDir ? { outputDir: base.outputDir } : {}),
      ...(base.filename ? { filename: base.filename } : {}),
      ...(base.overwrite ? { overwrite: true } : {}),
      signal,
    });
    return { paths: saved.map((t) => t.path), failed: [] };
  }
  const results = await yt.downloadFormats(info, {
    formats: action.formats,
    ...(base.outputDir ? { outputDir: base.outputDir } : {}),
    ...(base.filename ? { filename: base.filename } : {}),
    ...(base.overwrite ? { overwrite: true } : {}),
    ...(base.skipExisting ? { skipExisting: true } : {}),
    concurrency: settings.concurrency,
    signal,
    onProgress: (e) => view.update(e, info.title),
  });
  const failed: unknown[] = [];
  const paths: string[] = [];
  for (const r of results) {
    if (r.ok && r.path) paths.push(r.path);
    else {
      failed.push(r.error);
      view.log(
        `${pc.red('✖')} format ${r.format.id}: ${(r.error as Error | undefined)?.message ?? 'failed'}`,
      );
    }
  }
  return { paths, failed };
}

async function downloadSingle(
  yt: StreamFetch,
  target: VideoTarget,
  settings: CliSettings,
  interactive: boolean,
  signal: AbortSignal,
): Promise<number> {
  const info =
    target.info ??
    (await withSpinner(
      interactive,
      'Fetching video info…',
      () => yt.getInfo(target.url, { signal }),
      (found) => `${found.qualities.length} qualities, ${found.audioQualities.length} audio formats`,
    ));
  let options: DownloadOptions = { ...settings.download };

  if (interactive && !settings.selectionGiven) {
    prompts.note(`${pc.bold(info.title)}\n${pc.dim(summaryLine(info))}`, 'Video');
    options = await chooseDownloadOptions(info, options);
  } else if (!interactive || settings.selectionGiven) {
    say(`${pc.bold(info.title)} ${pc.dim(`· ${summaryLine(info)}`)}`);
  }

  const view: ProgressView = isInteractiveTerminal() ? createBarView() : createLineView();
  const onWarning = (w: { message: string }) => view.log(`${pc.yellow('!')} ${pc.yellow(w.message)}`);
  const onRetry = (r: { stage: string; attempt: number; reason: string }) => {
    if (settings.verbose) view.log(pc.dim(`retry ${r.stage} #${r.attempt}: ${r.reason}`));
  };
  yt.on('warning', onWarning);
  yt.on('retry', onRetry);
  let result: DownloadResult;
  try {
    if (settings.action) {
      const { paths, failed } = await runAction(yt, info, settings, signal, view);
      view.stop();
      (failed.length ? warn : success)(
        `Saved ${plural(paths.length, 'file')}${failed.length ? `, ${failed.length} failed` : ''}`,
      );
      for (const file of paths) process.stdout.write(`${file}\n`);
      return failed.length ? exitCodeFor(failed[0]) : EXIT.OK;
    }
    result = await yt.download(info, { ...options, signal, onProgress: (e) => view.update(e) });
  } finally {
    view.stop();
    yt.off('warning', onWarning);
    yt.off('retry', onRetry);
  }

  if (result.skipped) warn(`Already exists, skipped: ${result.path}`);
  else success(`Saved ${describeResult(result)} in ${formatDuration(result.durationMs / 1000)}`);
  process.stdout.write(`${result.path}\n`);
  if (interactive && !settings.selectionGiven) {
    await offerOpenFolder(path.dirname(result.path));
    prompts.outro('Done');
  }
  return EXIT.OK;
}

async function downloadBatch(
  yt: StreamFetch,
  targets: Targets,
  settings: CliSettings,
  interactive: boolean,
  signal: AbortSignal,
): Promise<number> {
  let options: DownloadOptions = { skipExisting: true, ...settings.download };
  if (interactive && !settings.selectionGiven)
    options = await chooseBatchOptions(targets.videos.length, options);
  for (const playlist of targets.playlists)
    say(`${pc.bold(playlist.title)} ${pc.dim(`· ${plural(playlist.entries.length, 'video')}`)}`);

  const view: ProgressView = isInteractiveTerminal() ? createBarView() : createLineView();
  const titles = new Map<string, string>();
  const onWarning = (w: { videoId?: string; message: string }) =>
    view.log(
      `${pc.yellow('!')} ${w.videoId ? pc.dim(`[${titles.get(w.videoId) ?? w.videoId}] `) : ''}${pc.yellow(w.message)}`,
    );
  yt.on('warning', onWarning);

  let failures: { url: string; error: unknown }[];
  try {
    const settled = await runQueue(
      targets.videos,
      settings.concurrency,
      async (target) => {
        const info = target.info ?? (await yt.getInfo(target.url, { signal }));
        titles.set(info.id, info.title);
        try {
          if (settings.action) {
            const { paths, failed } = await runAction(yt, info, settings, signal, view);
            view.finish(info.id);
            if (failed.length) throw failed[0];
            for (const file of paths) process.stdout.write(`${file}\n`);
            view.log(`${pc.green('✔')} ${plural(paths.length, 'file')} · ${info.title}`);
            return undefined as unknown as DownloadResult;
          }
          const result = await yt.download(info, {
            ...options,
            signal,
            onProgress: (e) => view.update(e, info.title),
          });
          view.finish(info.id);
          process.stdout.write(`${result.path}\n`);
          view.log(
            result.skipped
              ? `${pc.dim('–')} ${pc.dim(`skipped (exists): ${path.basename(result.path)}`)}`
              : `${pc.green('✔')} ${describeResult(result)}`,
          );
          return result;
        } catch (error) {
          view.finish(info.id);
          throw error;
        }
      },
      signal,
    );
    failures = settled
      .map((outcome, index) => ({ outcome, url: (targets.videos[index] as VideoTarget).url }))
      .filter((x) => !x.outcome.ok)
      .map((x) => ({ url: x.url, error: (x.outcome as { error: unknown }).error }));
  } finally {
    view.stop();
    yt.off('warning', onWarning);
  }

  const total = targets.videos.length;
  for (const { url, error } of failures) {
    process.stderr.write(`${pc.red('✖')} ${url}\n`);
    printError(error, settings.verbose);
  }
  const done = total - failures.length;
  (failures.length ? warn : success)(
    `${done}/${total} downloaded${failures.length ? `, ${failures.length} failed` : ''}`,
  );
  if (interactive && !settings.selectionGiven) prompts.outro('Done');
  return failures.length ? exitCodeFor(failures[0]?.error) : EXIT.OK;
}
