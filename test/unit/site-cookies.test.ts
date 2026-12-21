import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthRequiredError, BotCheckError } from '../../src/errors.js';
import { StreamFetch } from '../../src/StreamFetch.js';
import {
  clearCookieServerCache,
  getSiteDirectory,
  getSiteSessions,
  isYouTubeInput,
  siteForUrl,
} from '../../src/utils/cookie-server.js';
import { SAMPLE_INFO, createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const SERVER = 'https://cookies.test';
const INSTAGRAM = 'https://www.instagram.com/p/Cabc123/';
const VIMEO = 'https://vimeo.com/76979871';
const YOUTUBE = 'https://www.youtube.com/watch?v=abc123';

const netscape = (domain: string, name: string, value: string): string =>
  `# Netscape HTTP Cookie File\n${domain}\tTRUE\t/\tTRUE\t4102444800\t${name}\t${value}\n`;
const instagram = (id: string, marker: string) => ({
  id,
  netscape: netscape('.instagram.com', 'sessionid', marker),
});

interface SiteDef {
  hosts: string[];
  sessions: { id: string; netscape: string }[];
}
interface Mode {
  /** Logins by site id. */
  sites?: Record<string, SiteDef>;
  /** YouTube sessions (the original `/api/sessions`). */
  youtube?: { id: string; cookie: string }[];
  /** A server from before multi-site support: no `/api/sites`, `?site=` ignored. */
  old?: boolean;
  /** Knows the site in `/api/sites` but ignores `?site=` when asked for it. */
  ignoresSiteQuery?: boolean;
  down?: boolean;
}

function server(mode: Mode) {
  const requests: { url: string; method: string; body?: unknown }[] = [];
  const youtube = mode.youtube ?? [{ id: 'yt1', cookie: 'SID=yt-session; SAPISID=x' }];
  const fakeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    requests.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (mode.down) throw new TypeError('fetch failed');
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/sites') {
      if (mode.old) return new Response('Not found', { status: 404 });
      return Response.json({
        sites: [
          { id: 'youtube', hosts: ['youtube.com', 'youtu.be'], sessions: youtube.length },
          ...Object.entries(mode.sites ?? {}).map(([id, def]) => ({
            id,
            hosts: def.hosts,
            sessions: def.sessions.length,
          })),
        ],
      });
    }
    if (pathname === '/api/sessions') {
      const site = searchParams.get('site');
      if (site === null || mode.old || mode.ignoresSiteQuery) return Response.json({ sessions: youtube });
      if (site === 'youtube') return Response.json({ site, sessions: youtube });
      return Response.json({ site, sessions: mode.sites?.[site]?.sessions ?? [] });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
  const reports = () => requests.filter((r) => r.url.endsWith('/api/report'));
  const siteRequests = () =>
    requests.filter((r) => r.url.includes('/api/sites') || /\/api\/sessions\?site=/.test(r.url));
  return { fetch: fakeFetch, requests, reports, siteRequests };
}

beforeEach(() => clearCookieServerCache());
afterEach(() => vi.useRealTimers());

describe('site directory', () => {
  const directory = [
    { id: 'instagram', hosts: ['instagram.com'], sessions: 1 },
    { id: 'twitter', hosts: ['x.com', 'twitter.com', 't.co'], sessions: 2 },
    { id: 'dailymotion.com', hosts: ['dailymotion.com'], sessions: 1 },
  ];

  it('matches a link to its site by host, including subdomains', () => {
    expect(siteForUrl(directory, 'https://www.instagram.com/p/abc/')).toBe('instagram');
    expect(siteForUrl(directory, 'https://instagram.com/reel/abc/')).toBe('instagram');
    expect(siteForUrl(directory, 'https://mobile.twitter.com/a/status/1')).toBe('twitter');
    expect(siteForUrl(directory, 'https://x.com/a/status/1')).toBe('twitter');
    expect(siteForUrl(directory, 'https://www.dailymotion.com/video/x1')).toBe('dailymotion.com');
  });

  it('does not match look-alike hosts, other sites or things that are not links', () => {
    expect(siteForUrl(directory, 'https://notinstagram.com/p/abc')).toBeUndefined();
    expect(siteForUrl(directory, 'https://instagram.com.evil.test/p/abc')).toBeUndefined();
    expect(siteForUrl(directory, 'https://vimeo.com/1')).toBeUndefined();
    expect(siteForUrl(directory, 'ytsearch5:cats')).toBeUndefined();
    expect(siteForUrl(directory, 'abc123')).toBeUndefined();
  });

  it('prefers the most specific host', () => {
    const both = [
      { id: 'google', hosts: ['google.com'], sessions: 1 },
      { id: 'drive', hosts: ['drive.google.com'], sessions: 1 },
    ];
    expect(siteForUrl(both, 'https://drive.google.com/file/d/1')).toBe('drive');
    expect(siteForUrl(both, 'https://www.google.com/')).toBe('google');
  });

  it('knows which input belongs to YouTube', () => {
    expect(isYouTubeInput(undefined)).toBe(true);
    expect(isYouTubeInput('dQw4w9WgXcQ')).toBe(true);
    expect(isYouTubeInput('ytsearch3:cats')).toBe(true);
    expect(isYouTubeInput('https://www.youtube.com/watch?v=abc')).toBe(true);
    expect(isYouTubeInput('https://music.youtube.com/watch?v=abc')).toBe(true);
    expect(isYouTubeInput('https://youtu.be/abc')).toBe(true);
    expect(isYouTubeInput('https://www.instagram.com/p/abc')).toBe(false);
    expect(isYouTubeInput('https://notyoutube.com/x')).toBe(false);
  });
});

describe('getSiteDirectory / getSiteSessions', () => {
  it('lists the sites, caches for five minutes and cleans the hosts', async () => {
    vi.useFakeTimers();
    const s = server({
      sites: { instagram: { hosts: ['instagram.com'], sessions: [instagram('a', 'one')] } },
    });
    const options = { url: SERVER, fetch: s.fetch };
    const sites = await getSiteDirectory(options);
    expect(sites.map((x) => x.id)).toEqual(['youtube', 'instagram']);
    await getSiteDirectory(options);
    expect(s.requests).toHaveLength(1);
    vi.advanceTimersByTime(6 * 60_000);
    await getSiteDirectory(options);
    expect(s.requests).toHaveLength(2);
  });

  it('treats a server without /api/sites as having no sites, and does not nag about it', async () => {
    const s = server({ old: true });
    const errors: string[] = [];
    expect(await getSiteDirectory({ url: SERVER, fetch: s.fetch }, (e) => errors.push(e.message))).toEqual(
      [],
    );
    expect(errors).toEqual([]);
  });

  it('treats a server that is down as having no sites and reports the error once', async () => {
    vi.useFakeTimers();
    const s = server({ down: true });
    const errors: string[] = [];
    const options = { url: SERVER, fetch: s.fetch };
    expect(await getSiteDirectory(options, (e) => errors.push(e.message))).toEqual([]);
    expect(await getSiteDirectory(options, (e) => errors.push(e.message))).toEqual([]);
    expect(errors).toEqual(['fetch failed']);
    expect(s.requests).toHaveLength(1);
    vi.advanceTimersByTime(31_000);
    await getSiteDirectory(options);
    expect(s.requests).toHaveLength(2);
  });

  it('asks for one site by name and returns its cookies.txt logins', async () => {
    const s = server({
      sites: {
        instagram: { hosts: ['instagram.com'], sessions: [instagram('a', 'one'), instagram('b', 'two')] },
      },
    });
    const sessions = await getSiteSessions({ url: SERVER, fetch: s.fetch }, 'instagram');
    expect(sessions?.map((x) => x.id)).toEqual(['a', 'b']);
    expect(s.requests[0]?.url).toBe(`${SERVER}/api/sessions?site=instagram`);
  });

  it('never accepts YouTube sessions from a server that ignores ?site=', async () => {
    const s = server({ ignoresSiteQuery: true });
    const errors: string[] = [];
    expect(
      await getSiteSessions({ url: SERVER, fetch: s.fetch }, 'instagram', (e) => errors.push(e.message)),
    ).toBeNull();
    expect(errors[0]).toMatch(/per-site/);
  });

  it('skips entries without cookies.txt content', async () => {
    const odd = (async () =>
      Response.json({
        site: 'instagram',
        sessions: [
          { id: 'x', netscape: '  ' },
          { id: 'y', cookie: 'sessionid=1' },
          { id: 'z', netscape: 'a\0b' },
          { id: 'ok', netscape: netscape('.instagram.com', 'sessionid', 'v') },
        ],
      })) as typeof fetch;
    const sessions = await getSiteSessions({ url: SERVER, fetch: odd }, 'instagram');
    expect(sessions?.map((x) => x.id)).toEqual(['ok']);
  });
});

describe.skipIf(isWindows)('automatic cookies for the site of a link', () => {
  let dir: string;
  const instances: StreamFetch[] = [];
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-sitecookies-'));
  });
  afterEach(async () => {
    await Promise.all(instances.splice(0).map((yt) => yt.close()));
    await rm(dir, { recursive: true, force: true });
  });

  const IG_SITE = (...sessions: { id: string; netscape: string }[]) => ({
    instagram: { hosts: ['instagram.com'], sessions },
  });

  async function fakeGallery(): Promise<{
    path: string;
    calls: () => Promise<{ argv: string[]; cookies: string }[]>;
  }> {
    const log = path.join(dir, 'gallery-calls.jsonl');
    const file = path.join(dir, 'gallery-dl');
    await writeFile(
      file,
      `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('1.32.18'); process.exit(0); }
let cookies = '';
const i = a.indexOf('--cookies');
if (i !== -1) { try { cookies = fs.readFileSync(a[i + 1], 'utf8'); } catch {} }
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: a, cookies }) + '\\n');
if (!cookies || cookies.includes('ig-bad')) {
  console.error("[instagram][error] HttpError: '401 Unauthorized' for 'https://www.instagram.com/api/v1/media/1/info/'");
  process.exit(4);
}
console.log(JSON.stringify([[2, { category: 'instagram', subcategory: 'post' }],
  [3, 'https://img.test/1.jpg', { category: 'instagram', subcategory: 'post', filename: 'one', extension: 'jpg', num: 1 }]]));
`,
    );
    await chmod(file, 0o755);
    return {
      path: file,
      async calls() {
        try {
          return (await readFile(log, 'utf8'))
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as { argv: string[]; cookies: string });
        } catch {
          return [];
        }
      },
    };
  }

  const create = async (
    srv: ReturnType<typeof server>,
    refuse: string,
    extra: Record<string, unknown> = {},
  ) => {
    const fake = await createFakeYtDlp(SAMPLE_INFO, { botCheckWhenCookieIncludes: refuse });
    const gallery = await fakeGallery();
    const yt = await StreamFetch.create({
      ytdlpPath: fake.path,
      gallerydlPath: gallery.path,
      cacheDir: false,
      ytdlpAutoUpdate: false,
      gallerydlAutoUpdate: false,
      cookiesUrl: SERVER,
      fetch: srv.fetch,
      ...extra,
    });
    instances.push(yt);
    return { yt, fake, gallery };
  };
  const infoCalls = async (fake: Awaited<ReturnType<typeof createFakeYtDlp>>) =>
    (await fake.calls()).filter((c) => c.argv.includes('-J'));

  describe('yt-dlp', () => {
    it("uses the login of the link's site instead of the YouTube one, and never sends the link", async () => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')) });
      const { yt, fake } = await create(srv, 'never-matches');
      expect((await yt.getInfo(INSTAGRAM)).id).toBe('abc123');
      const call = (await infoCalls(fake)).at(-1);
      expect(call?.cookies).toContain('ig-good-login');
      expect(call?.cookies).not.toContain('yt-session');
      expect(srv.requests.some((r) => r.url.includes('Cabc123') || r.url.includes('instagram.com/p'))).toBe(
        false,
      );
      expect(srv.requests.filter((r) => r.url.includes('site=')).map((r) => r.url)).toEqual([
        `${SERVER}/api/sessions?site=instagram`,
      ]);
    });

    it('also uses it for a short link on one of the site hosts', async () => {
      const srv = server({
        sites: {
          pinterest: {
            hosts: ['pinterest.com', 'pin.it'],
            sessions: [{ id: 'p1', netscape: netscape('.pinterest.com', '_auth', 'pin-login') }],
          },
        },
      });
      const { yt, fake } = await create(srv, 'never-matches');
      await yt.getInfo('https://pin.it/1oXo0PNfO');
      expect((await infoCalls(fake)).at(-1)?.cookies).toContain('pin-login');
    });

    it('switches to the next login when the site refuses one, and reports the refused one', async () => {
      const srv = server({
        sites: IG_SITE(instagram('bad', 'ig-bad-login'), instagram('good', 'ig-good-login')),
      });
      const { yt, fake } = await create(srv, 'ig-bad-login');
      expect((await yt.getInfo(INSTAGRAM)).id).toBe('abc123');
      const calls = await infoCalls(fake);
      expect(calls.at(-1)?.cookies).toContain('ig-good-login');
      // The start position is random: the refused login is only reported if it was tried at all.
      if (calls.some((c) => c.cookies?.includes('ig-bad-login'))) {
        await vi.waitFor(() => expect(srv.reports()).toHaveLength(1));
        expect(srv.reports()[0]?.body).toMatchObject({ id: 'bad' });
      } else {
        expect(srv.reports()).toHaveLength(0);
      }
    });

    it('keeps using the login that worked', async () => {
      const srv = server({
        sites: IG_SITE(instagram('bad', 'ig-bad-login'), instagram('good', 'ig-good-login')),
      });
      const { yt, fake } = await create(srv, 'ig-bad-login');
      await yt.getInfo(INSTAGRAM);
      await yt.getInfo('https://www.instagram.com/p/Cother/');
      const calls = await infoCalls(fake);
      expect(calls.at(-1)?.cookies).toContain('ig-good-login');
      expect(calls.at(-2)?.cookies).toContain('ig-good-login');
    });

    it('gives up with the original error once every login was refused, and reports each', async () => {
      const srv = server({ sites: IG_SITE(instagram('a', 'ig-bad-1'), instagram('b', 'ig-bad-2')) });
      const { yt, fake } = await create(srv, 'ig-bad-');
      await expect(yt.getInfo(INSTAGRAM)).rejects.toBeInstanceOf(BotCheckError);
      expect(await infoCalls(fake)).toHaveLength(2);
      await vi.waitFor(() => expect(srv.reports()).toHaveLength(2));
      expect(
        srv
          .reports()
          .map((r) => (r.body as { id: string }).id)
          .sort(),
      ).toEqual(['a', 'b']);
    });

    it('reports a refused login even when it is the only one', async () => {
      const srv = server({ sites: IG_SITE(instagram('only', 'ig-bad-only')) });
      const { yt } = await create(srv, 'ig-bad-only');
      await expect(yt.getInfo(INSTAGRAM)).rejects.toBeInstanceOf(BotCheckError);
      await vi.waitFor(() => expect(srv.reports()).toHaveLength(1));
      expect(srv.reports()[0]?.body).toMatchObject({ id: 'only' });
    });

    it('keeps the normal cookies for a site the server has no login for, and asks nothing about it', async () => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')) });
      const { yt, fake } = await create(srv, 'never-matches');
      await yt.getInfo(VIMEO);
      expect((await infoCalls(fake)).at(-1)?.cookies).toContain('yt-session');
      expect(srv.requests.filter((r) => r.url.includes('site='))).toHaveLength(0);
    });

    it('does not ask for site logins on YouTube links', async () => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')) });
      const { yt, fake } = await create(srv, 'never-matches');
      await yt.getInfo(YOUTUBE);
      expect((await infoCalls(fake)).at(-1)?.cookies).toContain('yt-session');
      expect(srv.siteRequests()).toHaveLength(0);
    });

    it('works with a server that does not know about sites', async () => {
      const srv = server({ old: true });
      const { yt, fake } = await create(srv, 'never-matches');
      await yt.getInfo(INSTAGRAM);
      expect((await infoCalls(fake)).at(-1)?.cookies).toContain('yt-session');
      expect(srv.requests.filter((r) => r.url.includes('site='))).toHaveLength(0);
    });

    it('never uses YouTube sessions in place of a site login when the server ignores ?site=', async () => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')), ignoresSiteQuery: true });
      const { yt, fake } = await create(srv, 'never-matches');
      await yt.getInfo(INSTAGRAM);
      // Nothing usable came back: the link is treated like any other site (normal cookies, which Instagram ignores).
      const cookies = (await infoCalls(fake)).at(-1)?.cookies ?? '';
      expect(cookies).not.toContain('ig-good-login');
    });

    it('does nothing when the server is unreachable', async () => {
      const srv = server({ down: true });
      const { yt } = await create(srv, 'never-matches');
      expect((await yt.getInfo(INSTAGRAM)).id).toBe('abc123');
    });

    it.each([
      ['own cookies', { cookies: ['SID=mine; SAPISID=z'] }],
      ['cookies: false', { cookies: false }],
      ['cookiesUrl: false', { cookiesUrl: false }],
      ['cookiesFromBrowser', { cookiesFromBrowser: 'firefox' }],
    ])('is switched off by %s', async (_name, extra) => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')) });
      const { yt, fake } = await create(srv, 'never-matches', extra);
      await yt.getInfo(INSTAGRAM).catch(() => undefined);
      expect(srv.requests).toHaveLength(0);
      for (const call of await infoCalls(fake)) expect(call.cookies ?? '').not.toContain('ig-good-login');
    });

    it("does not rotate or report the YouTube sessions when another site's login wall refuses", async () => {
      const srv = server({
        youtube: [
          { id: 'y1', cookie: 'SID=yt-one; SAPISID=x' },
          { id: 'y2', cookie: 'SID=yt-two; SAPISID=y' },
        ],
      });
      const { yt, fake } = await create(srv, 'yt-');
      await expect(yt.getInfo(VIMEO)).rejects.toBeInstanceOf(BotCheckError);
      expect(await infoCalls(fake)).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 50));
      expect(srv.reports()).toHaveLength(0);
    });

    it('still rotates and reports the YouTube sessions on YouTube links', async () => {
      const srv = server({
        youtube: [
          { id: 'y1', cookie: 'SID=yt-bad; SAPISID=x' },
          { id: 'y2', cookie: 'SID=yt-good; SAPISID=y' },
        ],
      });
      const { yt, fake } = await create(srv, 'yt-bad');
      expect((await yt.getInfo(YOUTUBE)).id).toBe('abc123');
      expect((await infoCalls(fake)).at(-1)?.cookies).toContain('yt-good');
    });

    it('still rotates your own cookies on any site', async () => {
      const srv = server({});
      const { yt, fake } = await create(srv, 'own-bad', {
        cookies: ['SID=own-bad; SAPISID=x', 'SID=own-good; SAPISID=y'],
      });
      expect((await yt.getInfo(VIMEO)).id).toBe('abc123');
      expect((await infoCalls(fake)).at(-1)?.cookies).toContain('own-good');
    });
  });

  describe('gallery-dl pictures', () => {
    it('passes the login of the link site to gallery-dl as a cookies file', async () => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')) });
      const { yt, gallery } = await create(srv, 'never-matches');
      const list = await yt.images(INSTAGRAM);
      expect(list.items).toHaveLength(1);
      const call = (await gallery.calls()).at(-1);
      expect(call?.argv).toContain('--cookies');
      expect(call?.cookies).toContain('ig-good-login');
    });

    it('switches to the next login when Instagram answers 401', async () => {
      const srv = server({
        sites: IG_SITE(instagram('bad', 'ig-bad-login'), instagram('good', 'ig-good-login')),
      });
      const { yt, gallery } = await create(srv, 'never-matches');
      expect((await yt.images(INSTAGRAM)).items).toHaveLength(1);
      expect((await gallery.calls()).at(-1)?.cookies).toContain('ig-good-login');
    });

    it('fails with a login error (not an engine error) once every login was refused', async () => {
      const srv = server({ sites: IG_SITE(instagram('only', 'ig-bad-login')) });
      const { yt } = await create(srv, 'never-matches');
      const error = await yt.images(INSTAGRAM).catch((e) => e);
      expect(error).toBeInstanceOf(AuthRequiredError);
      await vi.waitFor(() => expect(srv.reports()).toHaveLength(1));
    });

    it('explains how to log in when no login is available', async () => {
      const srv = server({});
      const { yt } = await create(srv, 'never-matches');
      const error = await yt.images(INSTAGRAM).catch((e) => e);
      expect(error).toBeInstanceOf(AuthRequiredError);
      expect(error.hint).toMatch(/cookies/i);
    });

    it('lets your own cookies file win and does not ask the server', async () => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')) });
      const own = path.join(dir, 'mine.txt');
      await writeFile(own, netscape('.instagram.com', 'sessionid', 'my-own-login'));
      const { yt, gallery } = await create(srv, 'never-matches');
      await yt.images(INSTAGRAM, { cookiesFile: own });
      expect((await gallery.calls()).at(-1)?.cookies).toContain('my-own-login');
      expect(srv.requests.filter((r) => r.url.includes('site='))).toHaveLength(0);
    });

    it('downloads with the login too', async () => {
      const srv = server({ sites: IG_SITE(instagram('ig1', 'ig-good-login')) });
      const { yt, gallery } = await create(srv, 'never-matches');
      // The fake prints a listing for any run; downloadImages only needs it to exit cleanly.
      await yt.downloadImages(INSTAGRAM, { outputDir: path.join(dir, 'out') }).catch(() => undefined);
      expect((await gallery.calls()).at(-1)?.cookies).toContain('ig-good-login');
    });
  });
});
