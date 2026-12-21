import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StreamFetch, isStreamFetchError } from '../../src/index.js';
import { isWindows } from '../helpers/fake-ytdlp.js';

// Photo posts: yt-dlp finds the page but there is nothing to play (a Pinterest pin, an Instagram photo post).
// Everything runs offline against fake yt-dlp / gallery-dl scripts and a local picture server.
const cli = path.resolve(import.meta.dirname, '../../dist/cli.js');
const describeOnUnix = isWindows ? describe.skip : describe;
const describeIfBuilt = existsSync(cli) && !isWindows ? describe : describe.skip;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

describeOnUnix('photo posts (no video, no audio)', () => {
  let dir: string;
  let server: http.Server;
  let base: string;
  let pinYt: string;
  let carouselYt: string;
  let memberYt: string;
  let galleryOk: string;
  let galleryUnsupported: string;

  const script = async (name: string, body: string): Promise<string> => {
    const file = path.join(dir, name);
    await writeFile(file, `#!/usr/bin/env node\n${body}`);
    await chmod(file, 0o755);
    return file;
  };

  const fakeYtDlp = (json: unknown): string =>
    `const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('2026.12.12'); process.exit(0); }
if (a.includes('-J')) { console.log(JSON.stringify(${JSON.stringify(json)})); process.exit(0); }
console.error('ERROR: not used in this test'); process.exit(1);
`;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-pictures-'));
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const thumbnails = [
      { url: `${base}/236x/small.png`, width: 236, height: 236 },
      { url: `${base}/originals/big.png`, width: 1080, height: 1350 },
    ];
    pinYt = await script(
      'yt-dlp-pin',
      fakeYtDlp({
        id: '1101341283916625451',
        title: 'Pinterest video #1101341283916625451',
        extractor_key: 'Pinterest',
        webpage_url: 'https://www.pinterest.com/pin/1101341283916625451/',
        formats: [],
        thumbnails,
      }),
    );
    carouselYt = await script(
      'yt-dlp-carousel',
      fakeYtDlp({
        _type: 'playlist',
        id: 'BAUQdnLrdU',
        title: 'Post by someone',
        extractor_key: 'Instagram',
        webpage_url: 'https://www.instagram.com/p/BAUQdnLrdU/',
        entries: [
          { id: 'a', formats: [], duration: null, thumbnails },
          { id: 'b', formats: [], duration: null, thumbnails },
        ],
      }),
    );
    // A members-only video also has no usable formats, but it is a video: never treat it as a picture.
    memberYt = await script(
      'yt-dlp-member',
      fakeYtDlp({
        id: 'vid12345678',
        title: 'Members only',
        extractor_key: 'Youtube',
        webpage_url: 'https://www.youtube.com/watch?v=vid12345678',
        availability: 'subscriber_only',
        duration: 300,
        formats: [],
        thumbnails,
      }),
    );
    galleryOk = await script(
      'gallery-ok',
      `const fs = require('fs'); const path = require('path');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('1.32.18'); process.exit(0); }
if (a.includes('--dump-json')) {
  console.log(JSON.stringify([[2, { category: 'pinterest', subcategory: 'pin' }],
    [3, 'https://img.test/1.jpg', { category: 'pinterest', subcategory: 'pin', filename: 'one', extension: 'jpg', num: 1 }]]));
  process.exit(0);
}
const d = a[a.indexOf('--directory') + 1];
fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(d, 'one.jpg'), 'x'); console.log(path.join(d, 'one.jpg'));
`,
    );
    galleryUnsupported = await script(
      'gallery-unsupported',
      `const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('1.32.18'); process.exit(0); }
console.error('[gallery-dl][error] Unsupported URL'); process.exit(64);
`,
    );
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const create = (ytdlpPath: string, gallerydlPath: string) =>
    StreamFetch.create({
      ytdlpPath,
      gallerydlPath,
      ytdlpAutoUpdate: false,
      cookies: false,
      cookiesUrl: false,
    });

  describe('library', () => {
    it('marks a pin as picture-only and keeps its pictures, best first', async () => {
      const yt = await create(pinYt, galleryOk);
      try {
        const info = await yt.getInfo('https://www.pinterest.com/pin/1101341283916625451/');
        expect(info.pictureOnly).toBe(true);
        expect(info.formats).toHaveLength(0);
        expect(info.thumbnails[0]?.width).toBe(1080);
      } finally {
        await yt.close();
      }
    });

    it('does not call a members-only video a picture', async () => {
      const yt = await create(memberYt, galleryOk);
      try {
        const info = await yt.getInfo('https://www.youtube.com/watch?v=vid12345678');
        expect(info.pictureOnly).toBeUndefined();
      } finally {
        await yt.close();
      }
    });

    it('download() explains that there is nothing to play', async () => {
      const yt = await create(pinYt, galleryOk);
      try {
        const error = await yt.download('https://www.pinterest.com/pin/1101341283916625451/').catch((e) => e);
        expect(isStreamFetchError(error)).toBe(true);
        expect(error.code).toBe('NO_SUITABLE_FORMAT');
        expect(error.message).toMatch(/only pictures/);
        expect(error.hint).toMatch(/downloadAny/);
      } finally {
        await yt.close();
      }
    });

    it('getLinks() lists the pictures of a pin', async () => {
      const yt = await create(pinYt, galleryOk);
      try {
        const links = await yt.getLinks('https://www.pinterest.com/pin/1101341283916625451/');
        expect(links.pictureOnly).toBe(true);
        expect(links.combined).toHaveLength(0);
        expect(links.images.map((i) => i.label)).toEqual(['1080x1350', '236x236']);
        expect(links.images[0]?.container).toBe('png');
      } finally {
        await yt.close();
      }
    });

    it('resolve() tells a photo carousel from a video playlist', async () => {
      const yt = await create(carouselYt, galleryOk);
      try {
        const target = await yt.resolve('https://www.instagram.com/p/BAUQdnLrdU/');
        expect(target.kind).toBe('playlist');
        if (target.kind === 'playlist') expect(target.playlist.hasPictures).toBe(true);
      } finally {
        await yt.close();
      }
    });

    it('downloadAny() saves a pin with gallery-dl', async () => {
      const yt = await create(pinYt, galleryOk);
      const out = path.join(dir, 'any-gallery');
      try {
        const result = await yt.downloadAny('https://www.pinterest.com/pin/1101341283916625451/', {
          outputDir: out,
        });
        expect(result.kind).toBe('images');
        if (result.kind === 'images') {
          expect(result.result.source).toBe('gallery-dl');
          expect(result.result.files[0]).toMatch(/one\.jpg$/);
        }
      } finally {
        await yt.close();
      }
    });

    it('downloadAny() saves a photo carousel with gallery-dl', async () => {
      const yt = await create(carouselYt, galleryOk);
      try {
        const result = await yt.downloadAny('https://www.instagram.com/p/BAUQdnLrdU/', {
          outputDir: path.join(dir, 'any-carousel'),
        });
        expect(result.kind).toBe('images');
      } finally {
        await yt.close();
      }
    });

    it('falls back to the original picture yt-dlp found when gallery-dl cannot be used', async () => {
      const yt = await create(pinYt, galleryUnsupported);
      const out = path.join(dir, 'any-thumb');
      try {
        const result = await yt.downloadAny('https://www.pinterest.com/pin/1101341283916625451/', {
          outputDir: out,
        });
        expect(result.kind).toBe('images');
        if (result.kind === 'images') {
          expect(result.result.source).toBe('thumbnail');
          expect(result.result.count).toBe(1);
        }
        expect(await readdir(out)).toEqual(['pinterest 1101341283916625451.png']);

        // Running it again does not fail: the file is reported as already there.
        const again = await yt.downloadImages('https://www.pinterest.com/pin/1101341283916625451/', {
          outputDir: out,
        });
        expect(again.skipped).toHaveLength(1);
        expect(again.files).toHaveLength(0);
      } finally {
        await yt.close();
      }
    });

    it('images() lists the one picture when gallery-dl cannot be used', async () => {
      const yt = await create(pinYt, galleryUnsupported);
      try {
        const list = await yt.images('https://www.pinterest.com/pin/1101341283916625451/');
        expect(list.items).toHaveLength(1);
        expect(list.items[0]?.width).toBe(1080);
        expect(list.items[0]?.extension).toBe('png');
      } finally {
        await yt.close();
      }
    });

    it('still reports an unknown link as unsupported (no picture to fall back to)', async () => {
      const unknownYt = await script(
        'yt-dlp-unknown',
        "const a = process.argv.slice(2);\nif (a.includes('--version')) { console.log('2026.12.12'); process.exit(0); }\nconsole.error('ERROR: Unsupported URL: ' + a.at(-1)); process.exit(1);\n",
      );
      const yt = await create(unknownYt, galleryUnsupported);
      try {
        const error = await yt.downloadAny('https://example.com/nothing', { outputDir: dir }).catch((e) => e);
        expect(error.code).toBe('UNSUPPORTED_URL');
      } finally {
        await yt.close();
      }
    });
  });

  describeIfBuilt('command line', () => {
    // Async on purpose: the test's picture server lives in this process, and a synchronous
    // spawn would freeze it while the command line tries to download from it.
    const run = (args: string[]) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        // A proxy set in the machine's environment would capture the 127.0.0.1 test server too.
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          NO_COLOR: '1',
          STREAMFETCH_NO_UPDATE_CHECK: '1',
          CI: '1',
        };
        for (const key of [
          'HTTPS_PROXY',
          'https_proxy',
          'HTTP_PROXY',
          'http_proxy',
          'ALL_PROXY',
          'all_proxy',
        ])
          delete env[key];
        const child = execFile(
          process.execPath,
          [cli, ...args],
          { encoding: 'utf8', env, timeout: 90_000 },
          (error, stdout, stderr) => {
            const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
            resolve({ code, stdout, stderr });
          },
        );
        child.stdin?.end();
      });
    const common = ['--no-auto-update', '--anonymous'];

    it('streamfetch-dl <pin link> saves the pictures instead of asking for a video', async () => {
      const out = path.join(dir, 'cli-pin');
      const { code, stdout, stderr } = await run([
        'https://www.pinterest.com/pin/1101341283916625451/',
        '--ytdlp-path',
        pinYt,
        '--gallerydl-path',
        galleryOk,
        '-o',
        out,
        ...common,
      ]);
      expect(code, stderr).toBe(0);
      expect(stdout).toMatch(/one\.jpg/);
      expect(stderr).toMatch(/holds pictures/);
      expect(stderr).not.toMatch(/NO_SUITABLE_FORMAT|No formats/);
    });

    it('saves a photo carousel the same way', async () => {
      const { code, stdout, stderr } = await run([
        'https://www.instagram.com/share/BAUQdnLrdU',
        '--ytdlp-path',
        carouselYt,
        '--gallerydl-path',
        galleryOk,
        '-o',
        path.join(dir, 'cli-carousel'),
        ...common,
      ]);
      expect(code, stderr).toBe(0);
      expect(stdout).toMatch(/one\.jpg/);
    });

    it('saves the original picture when gallery-dl is not available for the link', async () => {
      const out = path.join(dir, 'cli-thumb');
      const { code, stdout, stderr } = await run([
        'https://www.pinterest.com/pin/1101341283916625451/',
        '--ytdlp-path',
        pinYt,
        '--gallerydl-path',
        galleryUnsupported,
        '-o',
        out,
        ...common,
      ]);
      expect(code, stderr).toBe(0);
      expect(stdout).toMatch(/pinterest 1101341283916625451\.png/);
      expect(stderr).toMatch(/only the one picture/);
      expect(await readdir(out)).toEqual(['pinterest 1101341283916625451.png']);
    });

    it('--no-gallery turns the picture path off and says what to do', async () => {
      const { code, stderr } = await run([
        'https://www.pinterest.com/pin/1101341283916625451/',
        '--ytdlp-path',
        pinYt,
        '--gallerydl-path',
        galleryOk,
        '--no-gallery',
        '-o',
        path.join(dir, 'cli-nogallery'),
        ...common,
      ]);
      expect(code).not.toBe(0);
      expect(stderr).toMatch(/only pictures|No formats|NO_SUITABLE_FORMAT/i);
    });
  });
});
