import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotCheckError } from '../../src/errors.js';
import { StreamFetch } from '../../src/StreamFetch.js';
import {
  DEFAULT_COOKIES_URL,
  clearCookieServerCache,
  dropServerSession,
  getServerSessions,
  resolveCookiesUrl,
} from '../../src/utils/cookie-server.js';
import { SAMPLE_INFO, createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const SERVER = 'https://cookies.test';
// The built-in sessions belong to YouTube, so these tests use a YouTube link.
const INFO_URL = 'https://www.youtube.com/watch?v=abc123';

interface FakeServer {
  fetch: typeof fetch;
  requests: {
    url: string;
    method: string;
    body?: unknown;
    apiKey?: string | null;
    userAgent?: string | null;
  }[];
}

function fakeServer(sessions: { id: string; cookie: string }[] | 'down'): FakeServer {
  const requests: FakeServer['requests'] = [];
  const fakeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      apiKey: headers.get('x-api-key'),
      userAgent: headers.get('user-agent'),
    });
    if (sessions === 'down') throw new TypeError('fetch failed');
    if (url.endsWith('/api/sessions')) return Response.json({ sessions });
    return Response.json({ ok: true });
  }) as typeof fetch;
  return { fetch: fakeFetch, requests };
}

const instances: StreamFetch[] = [];
beforeEach(() => clearCookieServerCache());
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(instances.splice(0).map((yt) => yt.close()));
});

describe('resolveCookiesUrl', () => {
  it('uses the built-in server by default', () => {
    expect(resolveCookiesUrl(undefined, {})).toBe(DEFAULT_COOKIES_URL);
  });
  it('prefers the option, then the environment, and strips trailing slashes', () => {
    expect(resolveCookiesUrl('https://a.test/', { STREAMFETCH_COOKIES_URL: 'https://b.test' })).toBe(
      'https://a.test',
    );
    expect(resolveCookiesUrl(undefined, { STREAMFETCH_COOKIES_URL: 'https://b.test//' })).toBe(
      'https://b.test',
    );
  });
  it('can be switched off', () => {
    expect(resolveCookiesUrl(false, {})).toBeUndefined();
    expect(resolveCookiesUrl(undefined, { STREAMFETCH_COOKIES_URL: 'off' })).toBeUndefined();
    expect(resolveCookiesUrl(undefined, { STREAMFETCH_COOKIES_URL: '' })).toBeUndefined();
  });
});

describe('getServerSessions', () => {
  const sessions = [{ id: 'a', cookie: 'SID=a' }];

  it('caches for five minutes and shares one request between callers', async () => {
    vi.useFakeTimers();
    const server = fakeServer(sessions);
    const options = { url: SERVER, fetch: server.fetch };
    const [first, second] = await Promise.all([getServerSessions(options), getServerSessions(options)]);
    expect(first).toEqual(sessions);
    expect(second).toEqual(sessions);
    expect(server.requests).toHaveLength(1);
    vi.advanceTimersByTime(4 * 60_000);
    await getServerSessions(options);
    expect(server.requests).toHaveLength(1);
    vi.advanceTimersByTime(2 * 60_000);
    await getServerSessions(options);
    expect(server.requests).toHaveLength(2);
  });

  it('identifies the package, runtime and platform in the User-Agent', async () => {
    const server = fakeServer(sessions);
    await getServerSessions({ url: SERVER, fetch: server.fetch });
    expect(server.requests[0]?.userAgent).toMatch(
      /^streamfetch-dl\/\d+\.\d+\.\d+ \(node\/[\d.]+; [a-z0-9]+; [a-z0-9_]+\)$/,
    );
  });

  it('sends the API key', async () => {
    const server = fakeServer(sessions);
    await getServerSessions({ url: SERVER, apiKey: 'secret', fetch: server.fetch });
    expect(server.requests[0]?.apiKey).toBe('secret');
  });

  it('returns null when the server is down and retries after 30 seconds', async () => {
    vi.useFakeTimers();
    const server = fakeServer('down');
    const errors: string[] = [];
    const options = { url: SERVER, fetch: server.fetch };
    expect(await getServerSessions(options, (e) => errors.push(e.message))).toBeNull();
    expect(await getServerSessions(options)).toBeNull();
    expect(server.requests).toHaveLength(1);
    expect(errors).toEqual(['fetch failed']);
    vi.advanceTimersByTime(31_000);
    await getServerSessions(options);
    expect(server.requests).toHaveLength(2);
  });

  it('ignores malformed entries and non-OK answers', async () => {
    const odd = (async () =>
      Response.json({
        sessions: [
          { id: 'x', cookie: '  ' },
          { id: 1, cookie: 'SID=1' },
          { id: 'ok', cookie: 'SID=ok' },
        ],
      })) as typeof fetch;
    expect(await getServerSessions({ url: SERVER, fetch: odd })).toEqual([{ id: 'ok', cookie: 'SID=ok' }]);
    clearCookieServerCache();
    const bad = (async () => new Response('nope', { status: 503 })) as typeof fetch;
    expect(await getServerSessions({ url: SERVER, fetch: bad })).toBeNull();
  });

  it('stops serving a dropped session from the cache', async () => {
    const server = fakeServer([
      { id: 'a', cookie: 'SID=a' },
      { id: 'b', cookie: 'SID=b' },
    ]);
    const options = { url: SERVER, fetch: server.fetch };
    await getServerSessions(options);
    dropServerSession(options, 'a');
    expect(await getServerSessions(options)).toEqual([{ id: 'b', cookie: 'SID=b' }]);
  });
});

describe.skipIf(isWindows)('StreamFetch with a cookie server', () => {
  const create = async (server: FakeServer, refuse: string, extra: Record<string, unknown> = {}) => {
    const fake = await createFakeYtDlp(SAMPLE_INFO, { botCheckWhenCookieIncludes: refuse });
    const yt = await StreamFetch.create({
      ytdlpPath: fake.path,
      cacheDir: false,
      ytdlpAutoUpdate: false,
      cookiesUrl: SERVER,
      fetch: server.fetch,
      ...extra,
    });
    instances.push(yt);
    return { yt, fake };
  };
  const infoCalls = async (fake: Awaited<ReturnType<typeof createFakeYtDlp>>) =>
    (await fake.calls()).filter((c) => c.argv.includes('-J'));

  it('uses the server sessions, rotates past a refused one and reports it', async () => {
    const server = fakeServer([
      { id: 'bad', cookie: 'SID=bad-session; SAPISID=x' },
      { id: 'good', cookie: 'SID=good-session; SAPISID=y' },
    ]);
    const { yt, fake } = await create(server, 'bad-session');
    expect((await yt.getInfo(INFO_URL)).id).toBe('abc123');
    expect((await infoCalls(fake)).at(-1)?.cookies).toContain('good-session');
    // The start position is random: the refused session is only reported if it was tried at all.
    const triedBad = (await infoCalls(fake)).some((c) => c.cookies?.includes('bad-session'));
    const reports = () => server.requests.filter((r) => r.url.endsWith('/api/report'));
    if (triedBad) {
      await vi.waitFor(() => expect(reports()).toHaveLength(1));
      expect(reports()[0]?.body).toMatchObject({ id: 'bad' });
    } else {
      expect(reports()).toHaveLength(0);
    }
  });

  it('reports a refused session even when it is the only one', async () => {
    const server = fakeServer([{ id: 'only', cookie: 'SID=bad-only; SAPISID=x' }]);
    const { yt } = await create(server, 'bad-only');
    await expect(yt.getInfo(INFO_URL)).rejects.toBeInstanceOf(BotCheckError);
    await vi.waitFor(() => {
      const report = server.requests.find((r) => r.url.endsWith('/api/report'));
      expect(report?.method).toBe('POST');
      expect(report?.body).toMatchObject({ id: 'only' });
    });
  });

  it('falls back to the bundled sessions when the server is down', async () => {
    const server = fakeServer('down');
    const { yt, fake } = await create(server, 'never-matches');
    expect((await yt.getInfo(INFO_URL)).id).toBe('abc123');
    expect((await infoCalls(fake)).at(-1)?.cookies).toBeTruthy();
  });

  it('does not contact the server when cookies are given explicitly', async () => {
    const server = fakeServer([{ id: 'a', cookie: 'SID=server-session; SAPISID=x' }]);
    const { yt, fake } = await create(server, 'never-matches', { cookies: ['SID=mine; SAPISID=z'] });
    await yt.getInfo(INFO_URL);
    expect(server.requests).toHaveLength(0);
    expect((await infoCalls(fake)).at(-1)?.cookies).toContain('mine');
  });

  it('does not contact the server when cookiesUrl is false', async () => {
    const server = fakeServer([{ id: 'a', cookie: 'SID=server-session; SAPISID=x' }]);
    const { yt } = await create(server, 'never-matches', { cookiesUrl: false });
    await yt.getInfo(INFO_URL);
    expect(server.requests).toHaveLength(0);
  });
});
