import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { downloadGallery, listGallery, parseGalleryJson } from '../../src/gallery/client.js';
import {
  galleryAsset,
  installGalleryDl,
  latestGalleryTag,
  PINNED_TAG,
  resolveGalleryDl,
  rollbackGalleryDl,
  updateGalleryDl,
} from '../../src/gallery/resolve.js';
import {
  GalleryDlNotFoundError,
  InvalidArgumentError,
  InvalidUrlError,
  UnsupportedUrlError,
} from '../../src/errors.js';
import { isWindows } from '../helpers/fake-ytdlp.js';

const DUMP = JSON.stringify([
  [2, { category: 'reddit', subcategory: 'submission', title: 'Cats' }],
  [
    3,
    'https://i.redd.it/a.jpg',
    {
      category: 'reddit',
      subcategory: 'submission',
      filename: 'a',
      extension: 'jpg',
      width: 800,
      height: 600,
      num: 1,
      id: 'x1',
      author: 'kitty',
      title: 'Cats',
    },
  ],
  [3, 'https://i.redd.it/b.png', { filename: 'b', extension: 'png', num: 2, user: { name: 'bob' } }],
  [6, 'https://reddit.com/r/more'],
]);

describe('parseGalleryJson', () => {
  it('reads files, queued links and site names', () => {
    const list = parseGalleryJson(DUMP);
    expect(list.category).toBe('reddit');
    expect(list.queued).toEqual(['https://reddit.com/r/more']);
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toMatchObject({
      url: 'https://i.redd.it/a.jpg',
      index: 1,
      filename: 'a',
      extension: 'jpg',
      width: 800,
      height: 600,
      author: 'kitty',
      id: 'x1',
      category: 'reddit',
    });
    expect(list.items[1]).toMatchObject({ extension: 'png', author: 'bob', category: 'reddit' });
  });
  it('handles empty output and rejects non-JSON', () => {
    expect(parseGalleryJson('')).toEqual({ items: [], queued: [] });
    expect(() => parseGalleryJson('not json')).toThrow(/not JSON/);
  });
});

describe('galleryAsset', () => {
  it('knows the standalone builds', () => {
    expect(galleryAsset('win32', 'x64')).toEqual({ asset: 'gallery-dl.exe', binary: 'gallery-dl.exe' });
    expect(galleryAsset('linux', 'x64')).toEqual({ asset: 'gallery-dl.bin', binary: 'gallery-dl' });
    expect(galleryAsset('linux', 'arm64')).toBeUndefined();
    expect(galleryAsset('darwin', 'arm64')).toBeUndefined();
  });
});

const supported = Boolean(galleryAsset()) && !isWindows;
const describeIf = supported ? describe : describe.skip;
const script = (version: string) =>
  `#!/usr/bin/env node\nif (process.argv.includes('--version')) console.log('${version}');\n`;
const BROKEN = '#!/usr/bin/env node\nprocess.exit(1);\n';

function codebergFetch(options: { version: string; api?: boolean; broken?: boolean }) {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    if (url.includes('/api/v1/repos/mikf/gallery-dl/releases/latest')) {
      if (options.api === false) return new Response('down', { status: 500 });
      return Response.json({ tag_name: `v${options.version}` });
    }
    if (url.endsWith('/releases/latest')) {
      return new Response(null, {
        status: 302,
        headers: { location: `https://codeberg.org/mikf/gallery-dl/releases/tag/v${options.version}` },
      });
    }
    if (url.includes('/releases/download/'))
      return new Response(options.broken ? BROKEN : script(options.version));
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { fetch: impl, urls };
}

describeIf('gallery-dl installation', () => {
  let cacheDir: string;
  beforeEach(async () => {
    cacheDir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-gdl-'));
  });
  afterEach(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('reads the latest tag from the API, then the redirect, then falls back to the pinned tag', async () => {
    expect(await latestGalleryTag(codebergFetch({ version: '1.40.0' }).fetch)).toBe('v1.40.0');
    expect(await latestGalleryTag(codebergFetch({ version: '1.40.1', api: false }).fetch)).toBe('v1.40.1');
    const dead = (async () => new Response('x', { status: 500 })) as typeof fetch;
    expect(await latestGalleryTag(dead)).toBe(PINNED_TAG);
  });

  it('downloads from codeberg, test-runs the file and installs it', async () => {
    const { fetch: f, urls } = codebergFetch({ version: '1.40.0' });
    const result = await installGalleryDl({ cacheDir, fetch: f });
    expect(result).toMatchObject({ source: 'managed', version: '1.40.0' });
    expect(
      urls.some((u) => u === 'https://codeberg.org/mikf/gallery-dl/releases/download/v1.40.0/gallery-dl.bin'),
    ).toBe(true);
    expect((await readdir(path.join(cacheDir, 'bin'))).sort()).toEqual(['gallery-dl', 'gallery-dl.json']);
    const state = JSON.parse(await readFile(path.join(cacheDir, 'bin', 'gallery-dl.json'), 'utf8'));
    expect(state.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('updates only when newer, keeps a backup, rolls back, and survives a broken build', async () => {
    await installGalleryDl({ cacheDir, fetch: codebergFetch({ version: '1.40.0' }).fetch });
    expect(
      await updateGalleryDl({ cacheDir, fetch: codebergFetch({ version: '1.40.0' }).fetch }),
    ).toMatchObject({ updated: false });
    expect(
      await updateGalleryDl({ cacheDir, fetch: codebergFetch({ version: '1.41.0' }).fetch }),
    ).toMatchObject({ updated: true, version: '1.41.0', previous: '1.40.0' });
    await expect(
      updateGalleryDl({ cacheDir, fetch: codebergFetch({ version: '1.42.0', broken: true }).fetch }),
    ).rejects.toBeInstanceOf(GalleryDlNotFoundError);
    expect((await resolveGalleryDl({ cacheDir, env: { PATH: '' }, autoUpdate: false })).version).toBe(
      '1.41.0',
    );
    expect(await rollbackGalleryDl({ cacheDir })).toMatchObject({ version: '1.40.0' });
    await expect(rollbackGalleryDl({ cacheDir })).rejects.toBeInstanceOf(GalleryDlNotFoundError);
  });

  it('installs on first use unless told not to, and honours an explicit path', async () => {
    const empty = { PATH: '' } as NodeJS.ProcessEnv;
    await expect(resolveGalleryDl({ cacheDir, env: empty, autoInstall: false })).rejects.toBeInstanceOf(
      GalleryDlNotFoundError,
    );
    const resolved = await resolveGalleryDl({
      cacheDir,
      env: empty,
      fetch: codebergFetch({ version: '1.40.0' }).fetch,
    });
    expect(resolved).toMatchObject({ source: 'managed', version: '1.40.0' });
    expect(await resolveGalleryDl({ cacheDir, env: empty, path: resolved.path })).toMatchObject({
      source: 'option',
    });
    await expect(
      resolveGalleryDl({ cacheDir, env: empty, path: '/nonexistent/gallery-dl' }),
    ).rejects.toBeInstanceOf(GalleryDlNotFoundError);
  });
});

/** A stand-in gallery-dl that prints a dump or writes files, like the real one. */
async function fakeGalleryDl(dir: string, body: string): Promise<string> {
  const file = path.join(dir, 'fake-gallery-dl');
  await writeFile(file, `#!/usr/bin/env node\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

describe.skipIf(isWindows)('gallery client', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-gclient-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists a gallery and passes range, proxy and cookies safely', async () => {
    const log = path.join(dir, 'args.json');
    const bin = await fakeGalleryDl(
      dir,
      `require('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\nconsole.log(${JSON.stringify(DUMP)});`,
    );
    const list = await listGallery('https://www.reddit.com/gallery/abc', {
      binary: bin,
      limit: 5,
      proxy: 'http://p:1',
      cookiesFile: '/c.txt',
      sleep: 2,
    });
    expect(list.items).toHaveLength(2);
    expect(JSON.parse(await readFile(log, 'utf8'))).toEqual([
      '--dump-json',
      '--cookies',
      '/c.txt',
      '--proxy',
      'http://p:1',
      '--sleep-request',
      '2',
      '--range',
      '1-5',
      '--',
      'https://www.reddit.com/gallery/abc',
    ]);
  });

  it('refuses unsafe input before starting anything', async () => {
    const bin = await fakeGalleryDl(dir, 'process.exit(0)');
    await expect(listGallery('--exec=evil', { binary: bin })).rejects.toBeInstanceOf(InvalidUrlError);
    await expect(listGallery('file:///etc/passwd', { binary: bin })).rejects.toBeInstanceOf(InvalidUrlError);
    await expect(listGallery('https://a.test/x', { binary: bin, range: '1; rm -rf' })).rejects.toBeInstanceOf(
      InvalidArgumentError,
    );
    await expect(listGallery('https://a.test/x', { binary: bin, limit: 0 })).rejects.toBeInstanceOf(
      InvalidArgumentError,
    );
  });

  it('maps gallery-dl exit codes to typed errors', async () => {
    const noExtractor = await fakeGalleryDl(
      dir,
      "console.error('[gallery-dl][error] No suitable extractor found'); process.exit(64);",
    );
    await expect(listGallery('https://a.test/x', { binary: noExtractor })).rejects.toBeInstanceOf(
      UnsupportedUrlError,
    );
  });

  it('downloads files and separates new files from skipped ones', async () => {
    const out = path.join(dir, 'out');
    const bin = await fakeGalleryDl(
      dir,
      `
      const fs = require('fs'); const path = require('path');
      const i = process.argv.indexOf('--directory'); const d = process.argv[i + 1];
      fs.mkdirSync(d, { recursive: true });
      for (const n of ['1.jpg', '2.jpg']) { fs.writeFileSync(path.join(d, n), 'x'); console.log(path.join(d, n)); }
      console.log('# ' + path.join(d, '0.jpg'));`,
    );
    const seen: string[] = [];
    const result = await downloadGallery('https://a.test/x', {
      binary: bin,
      outputDir: out,
      onFile: (f) => seen.push(path.basename(f)),
    });
    expect(result.files.map((f) => path.basename(f))).toEqual(['1.jpg', '2.jpg']);
    expect(result.skipped.map((f) => path.basename(f))).toEqual(['0.jpg']);
    expect(seen).toEqual(['1.jpg', '2.jpg']);
    expect(result.dir).toBe(out);
  });

  it('falls back to scanning the folder when the output format is unknown', async () => {
    const out = path.join(dir, 'out2');
    const bin = await fakeGalleryDl(
      dir,
      `
      const fs = require('fs'); const path = require('path');
      const d = process.argv[process.argv.indexOf('--directory') + 1];
      fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'z.png'), 'x');`,
    );
    const result = await downloadGallery('https://a.test/x', { binary: bin, outputDir: out });
    expect(result.files.map((f) => path.basename(f))).toEqual(['z.png']);
  });

  it('passes --no-skip when overwriting and reports failures', async () => {
    const out = path.join(dir, 'out3');
    const bin = await fakeGalleryDl(
      dir,
      `if (process.argv.includes('--no-skip')) { console.error('[gallery-dl][error] boom'); process.exit(4); }`,
    );
    await expect(
      downloadGallery('https://a.test/x', { binary: bin, outputDir: out, overwrite: true }),
    ).rejects.toThrow(/boom/);
  });
});
