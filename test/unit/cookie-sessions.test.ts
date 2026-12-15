import { afterEach, describe, expect, it } from 'vitest';
import { BotCheckError } from '../../src/errors.js';
import { StreamFetch } from '../../src/StreamFetch.js';
import { bundledSessions } from '../../src/utils/bundled-cookies.js';
import {
  decryptModule,
  encryptSessions,
  mergeSessions,
  parseNetscape,
  renderModule,
  toSessionHeader,
} from '../../scripts/bundle-cookies.mjs';
import { SAMPLE_INFO, createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const URL_ = 'https://example.com/watch/abc123';
const instances: StreamFetch[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((yt) => yt.close()));
});

describe('bundled sessions', () => {
  it('ships more than one session so a refused one can be replaced', () => {
    const sessions = bundledSessions();
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(new Set(sessions).size).toBe(sessions.length);
  });
});

describe.skipIf(isWindows)('session rotation', () => {
  const create = async (cookies: string[] | undefined, refuse: string) => {
    const fake = await createFakeYtDlp(SAMPLE_INFO, { botCheckWhenCookieIncludes: refuse });
    const yt = await StreamFetch.create({
      ytdlpPath: fake.path,
      cacheDir: false,
      ytdlpAutoUpdate: false,
      ...(cookies ? { cookies } : {}),
    });
    instances.push(yt);
    return { yt, fake };
  };
  const SESSION_BAD = 'SID=bad-session; SAPISID=bad-sig';
  const SESSION_OK = 'SID=good-session; SAPISID=good-sig';

  it('switches to the next session when one is refused, and keeps using the working one', async () => {
    const { yt, fake } = await create([SESSION_BAD, SESSION_OK], 'bad-session');
    // Start on the bad session regardless of the random start for explicit lists: both orders must succeed.
    const info = await yt.getInfo(URL_);
    expect(info.id).toBe('abc123');
    const used = (await fake.calls())
      .filter((c) => c.argv.includes('-J'))
      .map((c) => (c.cookies?.includes('good-session') ? 'good' : 'bad'));
    expect(used.at(-1)).toBe('good');
    // A second call reuses the working session without another failure.
    await yt.getInfo('https://example.com/watch/other');
    const after = (await fake.calls()).filter((c) => c.argv.includes('-J'));
    expect(after.at(-1)?.cookies).toContain('good-session');
  });

  it('gives up with the original error once every session was refused', async () => {
    const { yt } = await create([SESSION_BAD, 'SID=bad-two; SAPISID=bad-two'], 'bad-');
    await expect(yt.getInfo(URL_)).rejects.toBeInstanceOf(BotCheckError);
  });

  it('does not rotate with a single cookie source', async () => {
    const { yt, fake } = await create(['SID=bad-only; SAPISID=x'], 'bad-only');
    await expect(yt.getInfo(URL_)).rejects.toBeInstanceOf(BotCheckError);
    expect((await fake.calls()).filter((c) => c.argv.includes('-J'))).toHaveLength(1);
  });
});

describe('bundle-cookies script', () => {
  const NETSCAPE = [
    '# Netscape HTTP Cookie File',
    '.youtube.com\tTRUE\t/\tTRUE\t4102444800\tSID\tsid-one',
    '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t4102444800\t__Secure-3PSID\tpsid-one',
    '.google.com\tTRUE\t/\tTRUE\t4102444800\tSAPISID\tgoogle-copy',
    '.youtube.com\tTRUE\t/\tTRUE\t4102444800\tSAPISID\tyoutube-copy',
    '.example.org\tTRUE\t/\tTRUE\t4102444800\ttracker\tshould-not-leak',
    '.youtube.com\tTRUE\t/\tTRUE\t1\texpired\told',
  ].join('\n');

  it('keeps only live YouTube/Google cookies and prefers the youtube.com copy', () => {
    const header = toSessionHeader(NETSCAPE, 1_000_000)!;
    expect(header).toContain('SID=sid-one');
    expect(header).toContain('__Secure-3PSID=psid-one');
    expect(header).toContain('SAPISID=youtube-copy');
    expect(header).not.toContain('google-copy');
    expect(header).not.toContain('tracker');
    expect(header).not.toContain('expired');
    expect(parseNetscape(NETSCAPE)).toHaveLength(6);
  });

  it('accepts a raw Cookie header and rejects signed-out cookies', () => {
    expect(toSessionHeader('cookie: SID=a; SAPISID=b')).toBe('SID=a; SAPISID=b');
    expect(toSessionHeader('.youtube.com\tTRUE\t/\tTRUE\t0\tVISITOR_INFO1_LIVE\tx')).toBeUndefined();
    expect(toSessionHeader('PREF=f1=50000000')).toBeUndefined();
  });

  it('merges without duplicating the same account', () => {
    const merged = mergeSessions(['SID=a; X=1'], ['SID=a; X=2', 'SID=b; X=3']);
    expect(merged).toEqual(['SID=a; X=1', 'SID=b; X=3']);
  });

  it('round-trips through the generated module and always uses a fresh key', () => {
    const sessions = ['SID=a; SAPISID=b', 'SID=c; SAPISID=d'];
    const one = encryptSessions(sessions);
    const two = encryptSessions(sessions);
    expect(one.key.equals(two.key)).toBe(false);
    const source = renderModule(one);
    expect(decryptModule(source)).toEqual(sessions);
    expect(source).toContain('export function bundledSessions');
    expect(source).toContain('export function bundledCookies');
    expect(source).not.toContain('SID=a');
  });

  it('can read the sessions of the module that ships today', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(new URL('../../src/utils/bundled-cookies.ts', import.meta.url), 'utf8');
    expect(decryptModule(source)).toEqual(bundledSessions());
  });
});
