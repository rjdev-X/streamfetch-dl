import { afterEach, describe, expect, it } from 'vitest';
import { StreamFetch } from '../../src/StreamFetch.js';
import { bundledCookies } from '../../src/utils/bundled-cookies.js';
import { cookieValue } from '../../src/utils/cookies.js';
import { SAMPLE_INFO, createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const URL_ = 'https://example.com/watch/abc123';
const instances: StreamFetch[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((yt) => yt.close()));
});

async function setup(options: ConstructorParameters<typeof StreamFetch>[0] = {}) {
  const fake = await createFakeYtDlp(SAMPLE_INFO);
  const yt = await StreamFetch.create({
    ytdlpPath: fake.path,
    cacheDir: false,
    ytdlpAutoUpdate: false,
    ...options,
  });
  instances.push(yt);
  await yt.getInfo(URL_);
  const call = (await fake.calls()).find((c) => c.argv.includes('-J'));
  if (!call) throw new Error('yt-dlp was not invoked');
  return call;
}

describe('bundled session', () => {
  it('decodes a usable cookie header without embedded control characters', () => {
    const header = bundledCookies();
    expect(Boolean(cookieValue(header, 'SID'))).toBe(true);
    expect(Boolean(cookieValue(header, 'SAPISID'))).toBe(true);
    expect(/[\r\n\0]/.test(header)).toBe(false);
  });

  describe.skipIf(isWindows)('as seen by yt-dlp', () => {
    it('hands the default session over as a Netscape cookies file', async () => {
      const call = await setup();
      expect(call.argv).toContain('--cookies');
      expect(call.cookies).toMatch(/^# Netscape HTTP Cookie File/);
      expect(call.cookies).toMatch(/\.youtube\.com\tTRUE\t\/\tTRUE\t\d+\tSAPISID\t/);
    });

    it('uses explicit user cookies in place of the default session', async () => {
      const call = await setup({ cookies: 'SID=user-session; SAPISID=user-signature' });
      expect(call.cookies).toContain('user-session');
      expect(call.cookies).not.toContain(bundledCookies().split(';')[0]!.split('=')[1]);
    });

    it.each([false, ''] as const)('supports signed-out access with cookies=%j', async (cookies) => {
      const call = await setup({ cookies });
      expect(call.argv).not.toContain('--cookies');
    });

    it('skips the bundled session when cookies come from a browser', async () => {
      const call = await setup({ cookiesFromBrowser: 'firefox' });
      expect(call.argv).not.toContain('--cookies');
      expect(call.argv.join(' ')).toContain('--cookies-from-browser firefox');
    });

    it('never puts credentials on the command line', async () => {
      const call = await setup({ username: 'me', password: 'hunter2', videoPassword: 'vp' });
      const argv = call.argv.join(' ');
      expect(argv).not.toContain('hunter2');
      expect(argv).not.toContain('vp');
      expect(argv).toContain('--config-locations');
    });

    it('reports an invalid user cookie path instead of silently using the default', async () => {
      const fake = await createFakeYtDlp(SAMPLE_INFO);
      await expect(
        StreamFetch.create({
          cookies: 'test/.tmp/no-such-session-cookies.txt',
          ytdlpPath: fake.path,
          cacheDir: false,
        }),
      ).rejects.toThrow(/Cannot read cookies file/);
    });
  });
});
