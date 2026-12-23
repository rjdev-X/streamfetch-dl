import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgeRestrictedError,
  BotCheckError,
  MembersOnlyError,
  NoSuitableFormatError,
  PrivateVideoError,
  RegionBlockedError,
  VideoUnavailableError,
} from '../../src/errors.js';
import { StreamFetch } from '../../src/StreamFetch.js';
import { clearCookieServerCache } from '../../src/utils/cookie-server.js';
import { blamesSolver, explainNoFormats, warningLines } from '../../src/ytdlp/failures.js';
import { SAMPLE_INFO, createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const SERVER = 'https://cookies.test';
const YOUTUBE = 'https://www.youtube.com/watch?v=abc123';
const OTHER_VIDEO = 'https://www.youtube.com/watch?v=zzz999';
const VIMEO = 'https://vimeo.com/76979871';

const SABR =
  'YouTube may have enabled the SABR-only streaming experiment for your account. Some web client https formats have been skipped as they are missing a URL.';
const NO_RUNTIME =
  'No supported JavaScript runtime could be found. Only deno is enabled by default; to use another runtime add --js-runtimes RUNTIME[:PATH] to your command/config.';

function server(sessions: { id: string; cookie: string }[]) {
  const requests: { url: string; body?: unknown }[] = [];
  const fakeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url.endsWith('/api/sites')) return Response.json({ sites: [] });
    if (url.includes('/api/sessions')) return Response.json({ site: 'youtube', sessions });
    return Response.json({ ok: true });
  }) as typeof fetch;
  return { fetch: fakeFetch, reports: () => requests.filter((r) => r.url.endsWith('/api/report')) };
}

const two = [
  { id: 'a', cookie: 'SID=yt-empty-a; SAPISID=x' },
  { id: 'b', cookie: 'SID=yt-empty-b; SAPISID=y' },
];

describe('warning helpers', () => {
  it('keeps the WARNING lines of yt-dlp output', () => {
    const stderr = [
      '[youtube] abc: Downloading webpage',
      '\u001b[0;33mWARNING:\u001b[0m [youtube] abc: Some formats are missing',
      'WARNING: [youtube] abc: Some formats are missing',
      'ERROR: nope',
      'WARNING: second one',
    ].join('\n');
    expect(warningLines(stderr)).toEqual(['[youtube] abc: Some formats are missing', 'second one']);
    expect(warningLines('')).toEqual([]);
  });

  it('tells a machine problem (no JS runtime, challenge) from a login problem', () => {
    expect(blamesSolver([NO_RUNTIME])).toBe(true);
    expect(blamesSolver(['[youtube] abc: n challenge solving failed'])).toBe(true);
    expect(blamesSolver([SABR])).toBe(false);
    expect(blamesSolver([])).toBe(false);
  });

  it('explains why there are no formats', () => {
    expect(explainNoFormats([NO_RUNTIME])?.reason).toMatch(/JavaScript runtime/);
    expect(explainNoFormats(['n challenge solving failed'])?.reason).toMatch(/challenge/);
    expect(explainNoFormats([SABR])?.reason).toMatch(/SABR/);
    expect(explainNoFormats(['Unable to fetch GVS PO Token for web client'])?.reason).toMatch(/PO token/);
    expect(explainNoFormats(['Sign in to confirm your age'])?.reason).toMatch(/login/);
    expect(
      explainNoFormats([
        'The provided YouTube account cookies are no longer valid. They have likely been rotated',
      ])?.reason,
    ).toMatch(/no longer valid/);
    expect(explainNoFormats([])).toBeUndefined();
    expect(explainNoFormats(['something unrelated'])).toBeUndefined();
  });
});

describe.skipIf(isWindows)('videos that come back without formats', () => {
  const cleanups: (() => Promise<void>)[] = [];
  beforeEach(() => {
    clearCookieServerCache();
    // Always start with the first login so the order is predictable.
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(cleanups.splice(0).map((c) => c()));
  });

  async function create(
    sessions: { id: string; cookie: string }[],
    noFormats: Parameters<typeof createFakeYtDlp>[1] extends infer O
      ? O extends { noFormats?: infer N }
        ? N
        : never
      : never,
    extra: Record<string, unknown> = {},
    info: Record<string, unknown> = SAMPLE_INFO,
  ) {
    const srv = server(sessions);
    const fake = await createFakeYtDlp(info, { noFormats });
    const yt = await StreamFetch.create({
      ytdlpPath: fake.path,
      cacheDir: false,
      ytdlpAutoUpdate: false,
      cookiesUrl: SERVER,
      fetch: srv.fetch,
      ...extra,
    });
    cleanups.push(async () => {
      await yt.close();
      await rm(fake.path.replace(/yt-dlp$/, ''), { recursive: true, force: true });
    });
    const infoCalls = async () => (await fake.calls()).filter((c) => c.argv.includes('-J'));
    return { yt, srv, fake, infoCalls };
  }

  it('moves on to the next login when one gets no formats', async () => {
    const { yt, infoCalls, srv } = await create(
      [
        { id: 'a', cookie: 'SID=yt-empty-a; SAPISID=x' },
        { id: 'b', cookie: 'SID=yt-good-b; SAPISID=y' },
      ],
      { whenCookieIncludes: 'yt-empty', warning: SABR },
    );
    const info = await yt.getInfo(YOUTUBE);
    expect(info.formats.some((f) => f.kind !== 'image')).toBe(true);
    const calls = await infoCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.cookies).toContain('yt-empty-a');
    expect(calls[1]?.cookies).toContain('yt-good-b');
    // The video itself might be the problem: nobody is blamed while a login still works.
    expect(srv.reports()).toHaveLength(0);
  });

  it('asks without a login when every login gets no formats, blames them, and stays login-free for a while', async () => {
    const { yt, infoCalls, srv } = await create(two, { whenCookieIncludes: 'yt-empty', warning: SABR });
    const info = await yt.getInfo(YOUTUBE);
    expect(info.formats.some((f) => f.kind !== 'image')).toBe(true);
    const calls = await infoCalls();
    expect(calls.map((c) => c.cookies !== undefined)).toEqual([true, true, false]);
    await vi.waitFor(() => expect(srv.reports()).toHaveLength(2));
    expect(
      srv
        .reports()
        .map((r) => (r.body as { id: string }).id)
        .sort(),
    ).toEqual(['a', 'b']);

    // The next link goes login-free first: one request, no cookies.
    await yt.getInfo(OTHER_VIDEO);
    const after = await infoCalls();
    expect(after).toHaveLength(4);
    expect(after[3]?.cookies).toBeUndefined();
  });

  it('does the same for resolve()', async () => {
    const { yt, infoCalls } = await create(two, { whenCookieIncludes: 'yt-empty', warning: SABR });
    const target = await yt.resolve(YOUTUBE);
    expect(target.kind).toBe('video');
    expect((await infoCalls()).at(-1)?.cookies).toBeUndefined();
  });

  it('does not blame the logins when the warnings blame this machine', async () => {
    const { yt, srv, infoCalls } = await create(two, { whenCookieIncludes: 'yt-empty', warning: NO_RUNTIME });
    await yt.getInfo(YOUTUBE);
    expect(await infoCalls()).toHaveLength(3);
    await new Promise((r) => setTimeout(r, 50));
    expect(srv.reports()).toHaveLength(0);
  });

  it('keeps the info and explains why when nothing works', async () => {
    const { yt, srv, infoCalls } = await create(two, {
      whenCookieIncludes: 'yt-empty',
      anonymous: true,
      warning: NO_RUNTIME,
    });
    const info = await yt.getInfo(YOUTUBE);
    expect(info.title).toBe(SAMPLE_INFO.title);
    expect(info.warnings?.[0]).toMatch(/JavaScript runtime/);
    expect(await infoCalls()).toHaveLength(3);

    const error = await yt.stream(info, { type: 'audio' }).catch((e) => e);
    expect(error).toBeInstanceOf(NoSuitableFormatError);
    expect(error.message).toMatch(/JavaScript runtime/);
    expect(error.message).toMatch(/yt-dlp said/);
    expect(error.hint).toMatch(/Node 22/);
    expect(error.details.warnings[0]).toMatch(/JavaScript runtime/);
    expect(srv.reports()).toHaveLength(0);

    const download = await yt.download(info, { type: 'audio' }).catch((e) => e);
    expect(download).toBeInstanceOf(NoSuitableFormatError);
    expect(download.message).toMatch(/JavaScript runtime/);
  });

  it('does not mistake a YouTube video without formats or duration for a picture post', async () => {
    // Every player client failed (bot check, ignored by `--ignore-no-formats-error`): no formats, no duration.
    const youtube = { ...SAMPLE_INFO, extractor_key: 'Youtube', webpage_url: YOUTUBE };
    const { yt } = await create(
      two,
      {
        whenCookieIncludes: 'yt-empty',
        anonymous: true,
        warning: "[youtube] abc123: Sign in to confirm you're not a bot",
        bare: true,
      },
      {},
      youtube,
    );
    const info = await yt.getInfo(YOUTUBE);
    expect(info.pictureOnly).toBeFalsy();
    expect(info.warnings?.[0]).toMatch(/not a bot/);

    for (const error of [
      await yt.download(info, { type: 'audio' }).catch((e) => e),
      await yt.stream(info, { type: 'audio' }).catch((e) => e),
    ]) {
      expect(error).toBeInstanceOf(BotCheckError);
      expect(error.code).toBe('BOT_CHECK');
      expect(error.message).not.toMatch(/only pictures/);
      expect(error.message).toMatch(/not a bot/);
      expect(error.hint).not.toMatch(/downloadAny|downloadImages/);
      expect(error.hint).toMatch(/IP/);
      expect(error.details?.warnings).toEqual(info.warnings);
    }
  });

  it.each([
    ["This video is private. Sign in if you've been granted access", PrivateVideoError],
    ['Sign in to confirm your age. This video may be inappropriate for some users', AgeRestrictedError],
    ['Join this channel to get access to members-only content like this video', MembersOnlyError],
    ['The uploader has not made this video available in your country', RegionBlockedError],
    ['Video unavailable. This video is no longer available', VideoUnavailableError],
  ])('names the real reason for %s', async (warning, expected) => {
    const youtube = { ...SAMPLE_INFO, extractor_key: 'Youtube', webpage_url: YOUTUBE };
    const { yt } = await create(
      [],
      { anonymous: true, warning: `[youtube] abc123: ${warning}`, bare: true },
      { cookies: false },
      youtube,
    );
    const error = await yt.download(YOUTUBE, { type: 'audio' }).catch((e) => e);
    expect(error).toBeInstanceOf(expected);
    expect(error.details?.warnings?.[0]).toContain(warning);
  });

  it('keeps the plain message when yt-dlp said nothing useful', async () => {
    const { yt } = await create(
      [],
      { anonymous: true, warning: 'Some unrelated notice' },
      { cookies: false },
    );
    const info = await yt.getInfo(YOUTUBE);
    const error = await yt.stream(info, { type: 'audio' }).catch((e) => e);
    expect(error).toBeInstanceOf(NoSuitableFormatError);
    expect(error.message).toMatch(/^No downloadable formats were returned for this video\./);
    expect(error.message).toMatch(/Some unrelated notice/);
  });

  it('does not retry live streams and premieres, which have no formats yet', async () => {
    const live = { ...SAMPLE_INFO, is_live: true, live_status: 'is_live' };
    const { yt, infoCalls } = await create(
      two,
      { whenCookieIncludes: 'yt-empty', warning: 'Premieres in 2 hours' },
      {},
      live,
    );
    await yt.getInfo(YOUTUBE);
    expect(await infoCalls()).toHaveLength(1);
  });

  it('only recovers YouTube links', async () => {
    const { yt, infoCalls } = await create(two, { whenCookieIncludes: 'yt-empty', warning: SABR });
    await yt.getInfo(VIMEO);
    expect(await infoCalls()).toHaveLength(1);
  });

  it('leaves your own cookies alone', async () => {
    const { yt, infoCalls } = await create(
      [],
      { whenCookieIncludes: 'yt-empty', warning: SABR },
      { cookies: ['SID=yt-empty-own; SAPISID=z'] },
    );
    await yt.getInfo(YOUTUBE);
    expect(await infoCalls()).toHaveLength(1);
  });
});
