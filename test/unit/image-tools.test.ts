import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileExistsError, InvalidArgumentError, UnsupportedUrlError } from '../../src/errors.js';
import { StreamFetch } from '../../src/StreamFetch.js';
import { convertImage, extractFrame, videoToGif } from '../../src/image/tools.js';
import { ffmpegRaw, testFfmpeg } from '../helpers/media.js';
import { isWindows } from '../helpers/fake-ytdlp.js';

const ffmpeg = await testFfmpeg();
const describeIf = ffmpeg ? describe : describe.skip;

describeIf('image tools (real ffmpeg)', () => {
  let dir: string;
  let video: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-img-'));
    video = path.join(dir, 'clip.mp4');
    const made = await ffmpegRaw(ffmpeg!, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x360:rate=25:duration=4',
      '-pix_fmt',
      'yuv420p',
      '-y',
      video,
    ]);
    expect(made.code).toBe(0);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const header = async (file: string, bytes = 12) => (await readFile(file)).subarray(0, bytes);

  it('makes a looping GIF from part of a video', async () => {
    const out = await videoToGif(ffmpeg!, video, {
      start: 1,
      duration: 2,
      fps: 10,
      width: 320,
      output: path.join(dir, 'a.gif'),
    });
    expect((await header(out.path, 6)).toString('latin1')).toMatch(/^GIF8[79]a$/);
    expect(out.sizeBytes).toBeGreaterThan(1000);
    const probe = await ffmpegRaw(ffmpeg!, ['-hide_banner', '-i', out.path]);
    expect(probe.stderr).toMatch(/320x180/);
  });

  it('never enlarges and defaults the output next to the input', async () => {
    const out = await videoToGif(ffmpeg!, video, { duration: 1, width: 4000 });
    expect(out.path).toBe(path.join(dir, 'clip.gif'));
    expect((await ffmpegRaw(ffmpeg!, ['-hide_banner', '-i', out.path])).stderr).toMatch(/640x360/);
  });

  it('refuses to overwrite unless asked', async () => {
    await expect(videoToGif(ffmpeg!, video, { duration: 1 })).rejects.toBeInstanceOf(FileExistsError);
    await expect(videoToGif(ffmpeg!, video, { duration: 1, overwrite: true })).resolves.toBeTruthy();
    await expect(videoToGif(ffmpeg!, video, { output: video })).rejects.toBeInstanceOf(InvalidArgumentError);
  });

  it('writes into a folder, creating it, and replaces the original only when asked', async () => {
    const folder = path.join(dir, 'made', 'here');
    const png = path.join(dir, 'pic.png');
    await extractFrame(ffmpeg!, video, { at: 1, format: 'png', output: png, overwrite: true });
    const inFolder = await convertImage(ffmpeg!, png, { format: 'jpg', output: `${folder}/` });
    expect(inFolder.path).toBe(path.join(folder, 'pic.jpg'));
    const again = await convertImage(ffmpeg!, png, { format: 'jpg', output: folder, overwrite: true });
    expect(again.path).toBe(path.join(folder, 'pic.jpg'));
    // The picture itself: refused without overwrite, replaced (smaller) with it.
    await expect(convertImage(ffmpeg!, png, { format: 'png', output: png })).rejects.toBeInstanceOf(
      InvalidArgumentError,
    );
    const before = (await readFile(png)).length;
    await convertImage(ffmpeg!, png, { format: 'png', output: png, overwrite: true, width: 100 });
    expect((await readFile(png)).length).toBeLessThan(before);
  });

  it('leaves nothing behind when the time is beyond the end of the video', async () => {
    const gif = path.join(dir, 'beyond.gif');
    const jpg = path.join(dir, 'beyond.jpg');
    await expect(videoToGif(ffmpeg!, video, { start: 99, duration: 1, output: gif })).rejects.toBeInstanceOf(
      InvalidArgumentError,
    );
    await expect(extractFrame(ffmpeg!, video, { at: 99, output: jpg })).rejects.toBeInstanceOf(
      InvalidArgumentError,
    );
    const { readdir } = await import('node:fs/promises');
    const left = (await readdir(dir)).filter((name) => name.startsWith('beyond') || name.includes('.part.'));
    expect(left).toEqual([]);
  });

  it('saves a frame as jpg, png and webp, resized', async () => {
    const jpg = await extractFrame(ffmpeg!, video, {
      at: '0:02',
      width: 200,
      output: path.join(dir, 'f.jpg'),
    });
    expect([...(await header(jpg.path, 3))]).toEqual([0xff, 0xd8, 0xff]);
    const png = await extractFrame(ffmpeg!, video, { at: 1, format: 'png', output: path.join(dir, 'f.png') });
    expect((await header(png.path, 8)).toString('latin1')).toBe('\x89PNG\r\n\x1a\n');
    const webp = await extractFrame(ffmpeg!, video, {
      format: 'webp',
      quality: 50,
      output: path.join(dir, 'f.webp'),
    });
    const w = await header(webp.path, 12);
    expect(w.subarray(0, 4).toString()).toBe('RIFF');
    expect(w.subarray(8, 12).toString()).toBe('WEBP');
  });

  it('converts and resizes pictures, rejecting unknown formats and bad numbers', async () => {
    const src = path.join(dir, 'f.png');
    const small = await convertImage(ffmpeg!, src, {
      format: 'jpeg',
      width: 100,
      quality: 70,
      output: path.join(dir, 'small.jpg'),
    });
    expect([...(await header(small.path, 2))]).toEqual([0xff, 0xd8]);
    expect((await ffmpegRaw(ffmpeg!, ['-hide_banner', '-i', small.path])).stderr).toMatch(/100x56/);
    await expect(convertImage(ffmpeg!, src, { format: 'tiff' as never })).rejects.toBeInstanceOf(
      InvalidArgumentError,
    );
    await expect(extractFrame(ffmpeg!, video, { quality: 0 })).rejects.toBeInstanceOf(InvalidArgumentError);
    await expect(videoToGif(ffmpeg!, video, { fps: 99 })).rejects.toBeInstanceOf(InvalidArgumentError);
  });
});

describe.skipIf(isWindows)('StreamFetch.downloadAny', () => {
  let dir: string;
  const tool = async (name: string, body: string) => {
    const file = path.join(dir, name);
    await writeFile(file, `#!/usr/bin/env node\n${body}\n`);
    await chmod(file, 0o755);
    return file;
  };
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-any-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('hands pages that yt-dlp does not know to gallery-dl', async () => {
    const ytdlp = await tool(
      'yt-dlp',
      "if (process.argv.includes('--version')) { console.log('2026.11.23'); process.exit(0); } console.error('ERROR: Unsupported URL: https://pics.test/album/1'); process.exit(1);",
    );
    const gallery = await tool(
      'gallery-dl',
      `
      const fs = require('fs'); const path = require('path');
      if (process.argv.includes('--version')) { console.log('1.40.0'); process.exit(0); }
      const d = process.argv[process.argv.indexOf('--directory') + 1];
      fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'p1.jpg'), 'x'); console.log(path.join(d, 'p1.jpg'));`,
    );
    const yt = new StreamFetch({
      ytdlpPath: ytdlp,
      gallerydlPath: gallery,
      cacheDir: false,
      cookiesUrl: false,
      ytdlpAutoUpdate: false,
    });
    const out = path.join(dir, 'pics');
    const result = await yt.downloadAny('https://pics.test/album/1', { outputDir: out });
    expect(result.kind).toBe('images');
    if (result.kind === 'images')
      expect(result.result.files.map((f) => path.basename(f))).toEqual(['p1.jpg']);
    await yt.close();
  });

  it('reports the original error when neither engine knows the site', async () => {
    const ytdlp = await tool(
      'yt-dlp2',
      "if (process.argv.includes('--version')) { console.log('2026.11.23'); process.exit(0); } console.error('ERROR: Unsupported URL: https://x.test/'); process.exit(1);",
    );
    const gallery = await tool(
      'gallery-dl2',
      "if (process.argv.includes('--version')) { console.log('1.40.0'); process.exit(0); } console.error('No suitable extractor'); process.exit(64);",
    );
    const yt = new StreamFetch({
      ytdlpPath: ytdlp,
      gallerydlPath: gallery,
      cacheDir: false,
      cookiesUrl: false,
      ytdlpAutoUpdate: false,
    });
    await expect(
      yt.downloadAny('https://x.test/', { outputDir: path.join(dir, 'none') }),
    ).rejects.toBeInstanceOf(UnsupportedUrlError);
    await mkdir(dir, { recursive: true });
    await yt.close();
  });
});
