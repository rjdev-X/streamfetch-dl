import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeYtDlp, isWindows, SAMPLE_INFO } from '../helpers/fake-ytdlp.js';
import { testFfmpeg } from '../helpers/media.js';

// Needs `npm run build`. Everything runs offline against fake yt-dlp / gallery-dl scripts and real ffmpeg.
const cli = path.resolve(import.meta.dirname, '../../dist/cli.js');
const describeIfBuilt = existsSync(cli) && !isWindows ? describe : describe.skip;

function run(args: string[], cwd?: string) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd,
    env: { ...process.env, NO_COLOR: '1', STREAMFETCH_NO_UPDATE_CHECK: '1', CI: '1' },
    timeout: 90_000,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function ffmpeg(binary: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
  });
}

describeIfBuilt('CLI: new commands', () => {
  let dir: string;
  let ffmpegPath: string | undefined;
  let fakeYt: string;
  let fakeGallery: string;
  let unsupportedYt: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-clitools-'));
    ffmpegPath = await testFfmpeg();
    fakeYt = (await createFakeYtDlp(SAMPLE_INFO)).path;
    // A yt-dlp that does not know any link, like a real one does for a picture board.
    unsupportedYt = path.join(dir, 'yt-dlp-unsupported');
    await writeFile(
      unsupportedYt,
      "#!/usr/bin/env node\nif (process.argv.includes('--version')) { console.log('2026.11.23'); process.exit(0); }\nconsole.error('ERROR: Unsupported URL: ' + process.argv.at(-1)); process.exit(1);\n",
    );
    await chmod(unsupportedYt, 0o755);
    fakeGallery = path.join(dir, 'fake-gallery-dl');
    await writeFile(
      fakeGallery,
      `#!/usr/bin/env node
const fs = require('fs'); const path = require('path');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('1.32.18'); process.exit(0); }
if (a.includes('--dump-json')) {
  console.log(JSON.stringify([[2, { category: 'fake', subcategory: 'board' }],
    [3, 'https://img.test/1.jpg', { category: 'fake', subcategory: 'board', filename: 'one', extension: 'jpg', num: 1, width: 10, height: 20 }],
    [3, 'https://img.test/2.png', { category: 'fake', subcategory: 'board', filename: 'two', extension: 'png', num: 2 }]]));
  process.exit(0);
}
const d = a[a.indexOf('--directory') + 1];
fs.mkdirSync(d, { recursive: true });
for (const n of ['one.jpg', 'two.png']) { fs.writeFileSync(path.join(d, n), 'x'); console.log(path.join(d, n)); }
`,
    );
    await chmod(fakeGallery, 0o755);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists the new commands in --help', () => {
    const { code, stdout } = run(['--help']);
    expect(code).toBe(0);
    for (const word of [
      'images <url>',
      'gif <input>',
      'frame <input>',
      'convert <picture>',
      'links <url>',
      'tree <url>',
      'init [dir]',
      '--all-formats',
      '--gallerydl-path',
      '--no-gallery',
    ])
      expect(stdout).toContain(word);
  });

  it('accepts --all-formats, --format-ids, --thumbnails and --image (they were silently missing before)', () => {
    for (const flag of [
      ['--all-formats'],
      ['--format-ids', '1,2'],
      ['--thumbnails'],
      ['--all-thumbnails'],
      ['--image'],
    ]) {
      const { stderr } = run([
        'https://example.com/watch/abc123',
        ...flag,
        '--ytdlp-path',
        fakeYt,
        '--no-auto-update',
        '--anonymous',
        '-o',
        dir,
      ]);
      expect(stderr, flag.join(' ')).not.toMatch(/Unknown option/);
    }
  });

  it('init writes the example files and does not overwrite them without --force', async () => {
    const target = path.join(dir, 'init-test');
    expect(run(['init', target]).code).toBe(0);
    const names = (await readdir(target)).sort();
    expect(names).toEqual(['streamfetch-example.mjs', 'streamfetch-server.mjs']);
    expect(await readFile(path.join(target, 'streamfetch-server.mjs'), 'utf8')).toContain(
      "from 'streamfetch-dl/server'",
    );
    await writeFile(path.join(target, 'streamfetch-example.mjs'), 'mine');
    const again = run(['init', target]);
    expect(again.stderr).toMatch(/already exists/);
    expect(await readFile(path.join(target, 'streamfetch-example.mjs'), 'utf8')).toBe('mine');
    run(['init', target, '--force']);
    expect(await readFile(path.join(target, 'streamfetch-example.mjs'), 'utf8')).toContain(
      "from 'streamfetch-dl'",
    );
  });

  it('links prints direct links and --json is valid', () => {
    const args = [
      'links',
      'https://example.com/watch/abc123',
      '--ytdlp-path',
      fakeYt,
      '--no-auto-update',
      '--anonymous',
    ];
    const text = run(args);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain('https://cdn.example.com/v1.mp4');
    expect(text.stdout).toContain('https://cdn.example.com/a1.m4a');
    const json = JSON.parse(run([...args, '--json']).stdout);
    expect(json.video[0].formatId).toBe('v1');
  });

  it('tree prints a structure', () => {
    const { code, stdout } = run([
      'tree',
      'https://example.com/watch/abc123',
      '--ytdlp-path',
      fakeYt,
      '--no-auto-update',
      '--anonymous',
    ]);
    expect(code).toBe(0);
    expect(stdout).toContain('Sample');
  });

  it('images lists and downloads through gallery-dl', async () => {
    const base = ['--gallerydl-path', fakeGallery, '--ytdlp-path', fakeYt, '--no-auto-update', '--anonymous'];
    const list = run(['images', 'https://board.test/x', '--list', ...base]);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain('one');
    expect(list.stdout).toContain('10x20');
    const json = JSON.parse(run(['images', 'https://board.test/x', '--json', ...base]).stdout);
    expect(json.items).toHaveLength(2);
    expect(json.items[0].raw).toBeUndefined();
    const out = path.join(dir, 'pics');
    const saved = run(['images', 'https://board.test/x', '-o', out, ...base]);
    expect(saved.code).toBe(0);
    expect(
      saved.stdout
        .trim()
        .split('\n')
        .map((f) => path.basename(f)),
    ).toEqual(['one.jpg', 'two.png']);
  });

  it('images rejects missing and invalid links with exit code 2', () => {
    expect(run(['images']).code).toBe(2);
    expect(run(['images', 'not-a-url', '--gallerydl-path', fakeGallery]).code).toBe(2);
    expect(run(['images', 'file:///etc/passwd', '--gallerydl-path', fakeGallery]).code).toBe(2);
  });

  it('falls back to gallery-dl when yt-dlp does not know the link', async () => {
    const out = path.join(dir, 'fallback');
    const { code, stdout, stderr } = run([
      'https://board.test/x',
      '--ytdlp-path',
      unsupportedYt,
      '--gallerydl-path',
      fakeGallery,
      '--no-auto-update',
      '--anonymous',
      '-o',
      out,
    ]);
    expect(stderr).toMatch(/trying gallery-dl/);
    expect(code).toBe(0);
    expect(
      stdout
        .trim()
        .split('\n')
        .map((f) => path.basename(f)),
    ).toEqual(['one.jpg', 'two.png']);
  });

  it('--no-gallery keeps the original yt-dlp error', () => {
    const { code, stderr } = run([
      'https://board.test/x',
      '--no-gallery',
      '--ytdlp-path',
      unsupportedYt,
      '--gallerydl-path',
      fakeGallery,
      '--no-auto-update',
      '--anonymous',
    ]);
    expect(code).toBe(3);
    expect(stderr).not.toMatch(/trying gallery-dl/);
  });

  it('shows the yt-dlp error when gallery-dl does not know the link either', async () => {
    const none = path.join(dir, 'gallery-none');
    await writeFile(
      none,
      "#!/usr/bin/env node\nif (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }\nconsole.error('[gallery-dl][error] No suitable extractor found'); process.exit(64);\n",
    );
    await chmod(none, 0o755);
    const { code, stderr } = run([
      'https://nothing.test/x',
      '--ytdlp-path',
      unsupportedYt,
      '--gallerydl-path',
      none,
      '--no-auto-update',
      '--anonymous',
    ]);
    expect(code).toBe(3);
    expect(stderr).toMatch(/No extractor supports this URL/);
  });

  it('gif, frame and convert work on real files', async (ctx) => {
    if (!ffmpegPath) return ctx.skip();
    const video = path.join(dir, 'clip.mp4');
    await ffmpeg(ffmpegPath, [
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=3:size=320x180:rate=15',
      '-pix_fmt',
      'yuv420p',
      video,
    ]);

    const gif = run(['gif', video, '--duration', '2', '--width', '160', '--fps', '8']);
    expect(gif.code, gif.stderr).toBe(0);
    const gifFile = gif.stdout.trim();
    expect((await readFile(gifFile)).subarray(0, 6).toString()).toMatch(/^GIF8[79]a$/);
    expect(run(['gif', video, '--duration', '2']).stderr).toMatch(/already exists|exists/i); // no silent overwrite

    const frame = run(['frame', video, '--at', '1', '--to', 'png', '-o', path.join(dir, 'f.png')]);
    expect(frame.code, frame.stderr).toBe(0);
    expect((await readFile(path.join(dir, 'f.png'))).subarray(1, 4).toString()).toBe('PNG');

    const webp = run(['convert', path.join(dir, 'f.png'), '--to', 'webp', '--width', '100']);
    expect(webp.code, webp.stderr).toBe(0);
    expect((await readFile(webp.stdout.trim())).subarray(8, 12).toString()).toBe('WEBP');
  });

  it('validates tool arguments', () => {
    expect(run(['gif', path.join(dir, 'missing.mp4')]).code).toBe(2);
    expect(run(['gif', path.join(dir, 'missing.mp4'), '--fps', '99']).code).toBe(2);
    expect(run(['convert', path.join(dir, 'x.png')]).stderr).toMatch(/--to/);
    expect(run(['frame']).code).toBe(2);
  });

  it('engine --gallery shows the managed version of an explicit binary', () => {
    const { code, stdout } = run(['engine', '--gallery', '--gallerydl-path', fakeGallery]);
    expect(code).toBe(0);
    expect(stdout).toContain('gallery-dl 1.32.18');
  });
});
