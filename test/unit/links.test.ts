import { afterEach, describe, expect, it } from 'vitest';
import { buildLinks } from '../../src/links.js';
import { StreamFetch } from '../../src/StreamFetch.js';
import { SAMPLE_INFO, createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const INFO = {
  ...SAMPLE_INFO,
  formats: [
    ...(SAMPLE_INFO.formats as Record<string, unknown>[]),
    {
      format_id: 'm1',
      ext: 'mp4',
      vcodec: 'avc1.4d401f',
      acodec: 'mp4a.40.2',
      width: 1280,
      height: 720,
      tbr: 1500,
      url: 'https://cdn.example.com/m1.mp4?expire=1900000000',
      protocol: 'https',
      http_headers: { Cookie: 'secret=1', 'User-Agent': 'UA', Authorization: 'Bearer x' },
    },
    {
      format_id: 'hls1',
      ext: 'mp4',
      vcodec: 'avc1.4d401f',
      acodec: 'mp4a.40.2',
      width: 640,
      height: 360,
      tbr: 800,
      url: 'https://cdn.example.com/index.m3u8',
      protocol: 'm3u8_native',
    },
  ],
};

const instances: StreamFetch[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((yt) => yt.close()));
});

describe.skipIf(isWindows)('getLinks / buildLinks', () => {
  const links = async (manifests = false) => {
    const fake = await createFakeYtDlp(INFO);
    const yt = await StreamFetch.create({ ytdlpPath: fake.path, cacheDir: false, ytdlpAutoUpdate: false });
    instances.push(yt);
    return yt.getLinks('https://example.com/watch/abc123', { manifests });
  };

  it('sorts links into combined / video / audio, best first', async () => {
    const result = await links();
    expect(result.id).toBe('abc123');
    expect(result.combined.map((l) => l.formatId)).toEqual(['m1']);
    expect(result.video.map((l) => l.formatId)).toEqual(['v1']);
    expect(result.audio.map((l) => l.formatId)).toEqual(['a1']);
    expect(result.combined[0]?.label).toMatch(/720/);
  });

  it('leaves out HLS/DASH manifests unless asked', async () => {
    expect((await links()).manifests).toEqual([]);
    const withManifests = await links(true);
    expect(withManifests.manifests.map((l) => l.formatId)).toEqual(['hls1']);
    expect(withManifests.combined.map((l) => l.formatId)).not.toContain('hls1');
  });

  it('never exposes cookies or credentials in the headers', async () => {
    const result = await links();
    const headers = result.combined[0]?.headers ?? {};
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('cookie');
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('authorization');
    expect(JSON.stringify(result)).not.toContain('secret=1');
    expect(JSON.stringify(result)).not.toContain('Bearer');
  });

  it('reports when the first link expires and warns about IP-bound links', async () => {
    const result = await links();
    expect(result.expiresAt).toBe(1900000000 * 1000);
    expect(result.note).toMatch(/IP/);
  });

  it('is exported as a plain function too', async () => {
    const fake = await createFakeYtDlp(INFO);
    const yt = await StreamFetch.create({ ytdlpPath: fake.path, cacheDir: false, ytdlpAutoUpdate: false });
    instances.push(yt);
    const info = await yt.getInfo('https://example.com/watch/abc123');
    expect(buildLinks(info).video).toHaveLength(1);
  });
});
