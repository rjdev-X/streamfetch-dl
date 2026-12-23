import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AbortError, StreamFetch, VideoUnavailableError } from '../../src/index.js';
import { probeYtDlpVersion, resolveYtDlp } from '../../src/ytdlp/resolve.js';
import { avStreams, ffmpegRaw, probe, testFfmpeg } from '../helpers/media.js';
import { startMediaServer, type MediaServer } from '../helpers/server.js';

/**
 * Runs the real yt-dlp against a local server (its generic extractor), so the whole engine is exercised
 * without touching the internet. Needs ffmpeg and a yt-dlp binary (STREAMFETCH_YTDLP_PATH or on PATH).
 */
const ff = await testFfmpeg();
const ytdlpPath = process.env.STREAMFETCH_YTDLP_PATH ?? (await findOnPath()) ?? (await installForCi());
const ready = Boolean(ff && ytdlpPath && (await probeYtDlpVersion(ytdlpPath)));
const describeReal = ready ? describe : describe.skip;

/** CI has no yt-dlp preinstalled; let streamfetch-dl fetch its own, exactly as users get it. */
async function installForCi(): Promise<string | undefined> {
  if (!process.env.CI) return undefined;
  try {
    return (await resolveYtDlp({ autoUpdate: false })).path;
  } catch {
    return undefined;
  }
}

async function findOnPath(): Promise<string | undefined> {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
    if ((await probeYtDlpVersion(candidate)) !== undefined) return candidate;
  }
  return undefined;
}

describeReal('StreamFetch with the real yt-dlp engine (local generic sources)', () => {
  let media: string;
  let files: Record<string, Buffer>;
  let server: MediaServer;
  let work: string;
  let outDir: string;
  let yt: StreamFetch;

  beforeAll(async () => {
    media = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-dl-real-media-'));
    const run = async (args: string[]) => {
      const result = await ffmpegRaw(ff as string, ['-y', '-loglevel', 'error', ...args]);
      if (result.code !== 0) throw new Error(result.stderr);
    };
    const v = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25'];
    const a = ['-f', 'lavfi', '-i', 'sine=frequency=440'];
    await run([
      ...v,
      ...a,
      '-t',
      '3',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      path.join(media, 'muxed.mp4'),
    ]);
    await run([...a, '-t', '3', '-c:a', 'libmp3lame', path.join(media, 'song.mp3')]);
    await run([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x120:rate=10',
      '-t',
      '2',
      '-loop',
      '0',
      path.join(media, 'anim.gif'),
    ]);
    await run(['-f', 'lavfi', '-i', 'testsrc=size=160x120', '-frames:v', '1', path.join(media, 'pic.png')]);
    await run([...v, '-t', '2', '-c:v', 'libvpx-vp9', path.join(media, 'clip.webm')]);
    await run([...a, '-t', '2', path.join(media, 'tone.wav')]);
    // HLS with a separate audio rendition: yt-dlp reports video-only and audio-only formats.
    await mkdir(path.join(media, 'hls'), { recursive: true });
    await run([
      ...v,
      ...a,
      '-t',
      '4',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-f',
      'hls',
      '-hls_time',
      '2',
      '-hls_playlist_type',
      'vod',
      '-var_stream_map',
      'v:0,agroup:aud a:0,agroup:aud,default:yes',
      '-master_pl_name',
      'master.m3u8',
      '-hls_segment_filename',
      path.join(media, 'hls', 'seg_%v_%d.ts'),
      path.join(media, 'hls', 'out_%v.m3u8'),
    ]);
    files = {
      '/page.html': Buffer.from(
        '<html><head><title>Subs page</title></head><body><video controls><source src="muxed.mp4" type="video/mp4"><track kind="subtitles" srclang="en" label="English" src="en.vtt"></video></body></html>',
      ),
      '/en.vtt': Buffer.from(
        'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello world\n\n00:00:02.000 --> 00:00:03.500\nSecond line\n',
      ),
    };
    for (const name of await readdir(media)) {
      if (name !== 'hls') files[`/${name}`] = await readFile(path.join(media, name));
    }
    for (const name of await readdir(path.join(media, 'hls'))) {
      files[`/hls/${name}`] = await readFile(path.join(media, 'hls', name));
    }
  }, 120_000);

  afterAll(async () => {
    if (media) await rm(media, { recursive: true, force: true });
  });

  beforeEach(async () => {
    work = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-dl-real-'));
    outDir = path.join(work, 'out');
    server = await startMediaServer(files, { rangeMode: 'header' });
    yt = await StreamFetch.create({
      ytdlpPath: ytdlpPath as string,
      ffmpegPath: ff as string,
      cookies: false,
      cacheDir: path.join(work, 'cache'),
      tempDir: path.join(work, 'tmp'),
      ytdlpAutoUpdate: false,
    });
  });

  afterEach(async () => {
    await yt.close();
    await server.close();
    await rm(work, { recursive: true, force: true });
  });

  it('extracts and downloads a plain file from a generic site', async () => {
    const info = await yt.getInfo(`${server.url}/muxed.mp4`);
    expect(info.extractor).toBe('generic');
    expect(info.formats[0]).toMatchObject({ kind: 'muxed', container: 'mp4' });
    const result = await yt.download(info, { outputDir: outDir });
    expect(result.container).toBe('mp4');
    expect(avStreams(await probe(ff as string, result.path))).toEqual(['h264', 'aac']);
    expect(await readdir(path.join(work, 'tmp'))).toEqual([]);
  });

  it('merges separate HLS video and audio renditions through ffmpeg', async () => {
    const info = await yt.getInfo(`${server.url}/hls/master.m3u8`);
    const kinds = info.formats.map((f) => f.kind).sort();
    expect(kinds).toContain('audio');
    expect(kinds).toContain('video');
    expect(info.formats.every((f) => f.protocol.startsWith('m3u8'))).toBe(true);
    const result = await yt.download(info, { outputDir: outDir, filename: 'hls-{id}' });
    expect(result.video && result.audio).toBeTruthy();
    expect(avStreams(await probe(ff as string, result.path))).toEqual(['h264', 'aac']);
  });

  it('downloads audio-only sources as audio even when video was requested', async () => {
    const result = await yt.download(`${server.url}/song.mp3`, { outputDir: outDir });
    expect(result.path.endsWith('.mp3')).toBe(true);
    expect(result.warnings.join(' ')).toMatch(/no video/);
  });

  it('converts to mp3 and trims', async () => {
    const result = await yt.download(`${server.url}/muxed.mp4`, {
      type: 'audio',
      audioFormat: 'mp3',
      range: { start: 1, end: 2 },
      outputDir: outDir,
    });
    const probed = await probe(ff as string, result.path);
    expect(avStreams(probed)).toEqual(['mp3']);
    expect(probed.durationSec).toBeGreaterThan(0.7);
    expect(probed.durationSec).toBeLessThan(1.5);
  });

  it('lets yt-dlp do everything in native mode, including a raw selector', async () => {
    const result = await yt.download(`${server.url}/muxed.mp4`, {
      native: true,
      outputDir: outDir,
      filename: 'native',
      formatSelector: 'b',
    });
    expect(path.basename(result.path)).toBe('native.mp4');
    expect(avStreams(await probe(ff as string, result.path))).toEqual(['h264', 'aac']);
  });

  it('reports subtitle tracks and saves them next to the video', async () => {
    const info = await yt.getInfo(`${server.url}/page.html`);
    expect(info.subtitles).toMatchObject([{ lang: 'en', auto: false }]);
    const result = await yt.download(info, {
      outputDir: outDir,
      filename: 'subbed',
      subtitles: { languages: ['en'] },
    });
    expect(result.subtitleFiles?.map((f) => path.basename(f))).toEqual(['subbed.en.srt']);
    expect(await readFile(result.subtitleFiles?.[0] as string, 'utf8')).toContain('Hello world');
  });

  it.each(['mp4', 'mkv'] as const)('embeds subtitles into %s', async (container) => {
    const result = await yt.download(`${server.url}/page.html`, {
      outputDir: outDir,
      container,
      subtitles: { languages: ['en'], mode: 'embed' },
    });
    expect(result.subtitleFiles).toBeUndefined();
    const streams = (await probe(ff as string, result.path)).streams.map((s) => s.type.toLowerCase());
    expect(streams).toContain('subtitle');
  });

  it('saves GIFs and pictures exactly as served', async () => {
    const gif = await yt.download(`${server.url}/anim.gif`, { outputDir: outDir });
    expect(gif.path.endsWith('.gif')).toBe(true);
    expect(gif.image?.kind).toBe('image');
    expect((await readFile(gif.path)).equals(files['/anim.gif'] as Buffer)).toBe(true);

    const png = await yt.download(`${server.url}/pic.png`, {
      outputDir: outDir,
      type: 'image',
      overwrite: true,
    });
    expect(png.path.endsWith('.png')).toBe(true);
    expect((await readFile(png.path)).equals(files['/pic.png'] as Buffer)).toBe(true);
  });

  it('handles other containers: webm, wav', async () => {
    const webm = await yt.download(`${server.url}/clip.webm`, { outputDir: outDir, container: 'webm' });
    expect(webm.path.endsWith('.webm')).toBe(true);
    const wav = await yt.download(`${server.url}/tone.wav`, { outputDir: outDir });
    expect(wav.path.endsWith('.wav')).toBe(true);
    expect(wav.warnings.join(' ')).toMatch(/no video/);
  });

  it('saves every format of a source as separate original files', async () => {
    const results = await yt.downloadFormats(`${server.url}/hls/master.m3u8`, { outputDir: outDir });
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results.every((r) => r.ok)).toBe(true);
    const kinds = results.map((r) => r.format.kind).sort();
    expect(kinds).toContain('audio');
    expect(kinds).toContain('video');
    // Each file is its own stream: the video-only file has no audio, the audio-only file no video.
    for (const r of results) {
      const streams = avStreams(await probe(ff as string, r.path as string));
      expect(streams.length).toBe(1);
    }
  });

  it('resolves a link as a video and exposes the raw yt-dlp info', async () => {
    const target = await yt.resolve(`${server.url}/muxed.mp4`);
    expect(target.kind).toBe('video');
    const raw = await yt.getRawInfo(`${server.url}/muxed.mp4`);
    expect(raw.extractor).toBe('generic');
  });

  it('streams a format through yt-dlp without ffmpeg', async () => {
    const stream = await yt.stream(`${server.url}/muxed.mp4`, { type: 'video' });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).length).toBe(files['/muxed.mp4']?.length);
  });

  it('refuses to overwrite and honours skipExisting', async () => {
    await yt.download(`${server.url}/muxed.mp4`, { outputDir: outDir });
    await expect(yt.download(`${server.url}/muxed.mp4`, { outputDir: outDir })).rejects.toMatchObject({
      code: 'FILE_EXISTS',
    });
    const skipped = await yt.download(`${server.url}/muxed.mp4`, { outputDir: outDir, skipExisting: true });
    expect(skipped.skipped).toBe(true);
  });

  it('cancels cleanly', async () => {
    const controller = new AbortController();
    const pending = yt.download(`${server.url}/hls/master.m3u8`, {
      outputDir: outDir,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 700);
    await expect(pending).rejects.toBeInstanceOf(AbortError);
    expect(await readdir(path.join(work, 'tmp')).catch(() => [])).toEqual([]);
  });

  it('maps missing pages to typed errors', async () => {
    await expect(yt.getInfo(`${server.url}/nope.mp4`)).rejects.toBeInstanceOf(VideoUnavailableError);
  });

  it('lists the supported sites and reports the engine', async () => {
    const sites = await yt.sites();
    expect(sites.length).toBeGreaterThan(1000);
    expect(sites.map((s) => s.toLowerCase())).toEqual(expect.arrayContaining(['youtube', 'vimeo']));
    expect((await yt.describeExtractor()).engine).toMatch(/^yt-dlp \d{4}\./);
  });

  it('downloads several links with downloadMany', async () => {
    const results = await yt.downloadMany([`${server.url}/muxed.mp4`, `${server.url}/song.mp3`], {
      outputDir: outDir,
      concurrency: 2,
    });
    expect(results.map((r) => r.ok)).toEqual([true, true]);
  });

  it('keeps going when one link of downloadMany cannot be read', async () => {
    const results = await yt.downloadMany(
      [`${server.url}/does-not-exist.mp4`, `${server.url}/muxed.mp4`, 'not a link at all'],
      { outputDir: outDir, concurrency: 2 },
    );
    expect(results.map((r) => r.ok)).toEqual([false, true, false]);
    expect(results.map((r) => r.input)).toEqual([
      `${server.url}/does-not-exist.mp4`,
      `${server.url}/muxed.mp4`,
      'not a link at all',
    ]);
    expect(results[0]?.ok === false && results[0].error).toBeInstanceOf(Error);
  });
});
