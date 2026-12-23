import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { StreamFetch } from '../../src/StreamFetch.js';
import { createServer, type HandlerOptions } from '../../src/server.js';
import { SAMPLE_INFO, createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function start(options: HandlerOptions = {}) {
  const fake = await createFakeYtDlp(SAMPLE_INFO);
  const client = await StreamFetch.create({ ytdlpPath: fake.path, cacheDir: false, ytdlpAutoUpdate: false });
  closers.push(() => client.close());
  const server: http.Server = createServer({ client, port: 0, host: '127.0.0.1', ...options });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (query: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/?${query}`, { headers });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as Record<string, any>, headers: res.headers };
  };
  return { get, base, fake };
}

const LINK = encodeURIComponent('https://example.com/watch/abc123');

describe.skipIf(isWindows)('server handler', () => {
  it('explains itself when no action is given', async () => {
    const { get } = await start();
    const { status, body } = await get('');
    expect(status).toBe(200);
    expect(Object.keys(body.actions)).toContain('stream');
  });

  it('info returns title, thumbnail data and qualities', async () => {
    const { get } = await start();
    const { status, body } = await get(`action=info&url=${LINK}`);
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.id).toBe('abc123');
    expect(body.data.title).toBe('Sample');
  });

  it('links returns sorted direct links', async () => {
    const { get } = await start();
    const { body } = await get(`action=links&url=${LINK}`);
    expect(body.data.video[0].formatId).toBe('v1');
    expect(body.data.audio[0].formatId).toBe('a1');
  });

  it('formats and raw return the details', async () => {
    const { get } = await start();
    const formats = await get(`action=formats&url=${LINK}`);
    expect(formats.body.data.formats.length).toBe(2);
    const raw = await get(`action=raw&url=${LINK}`);
    expect(raw.body.data.id).toBe('abc123');
  });

  it('sites lists extractors and can filter', async () => {
    const { get } = await start();
    const { body } = await get('action=sites&filter=vim');
    expect(body.data).toEqual(['vimeo']);
  });

  it('rejects bad input with a clear 400', async () => {
    const { get } = await start();
    expect((await get('action=info')).status).toBe(400);
    expect((await get('action=info&url=not-a-link')).body.code).toBe('INVALID_URL');
    expect((await get('action=info&url=file:///etc/passwd')).status).toBe(400);
    expect((await get('action=nope')).status).toBe(400);
    expect((await get(`action=stream&url=${LINK}&quality=1080p;rm`)).body.code).toBe('INVALID_ARGUMENT');
    expect((await get(`action=stream&url=${LINK}&type=audio&format=exe`)).body.code).toBe('INVALID_ARGUMENT');
    expect((await get(`action=stream&url=${LINK}&type=bogus`)).body.code).toBe('INVALID_ARGUMENT');
    expect((await get(`action=extract&url=${LINK}&depth=9`)).status).toBe(400);
    expect((await get(`action=extract&url=${LINK}&items=1;2`)).status).toBe(400);
    expect((await get('action=search&q=')).status).toBe(400);
    expect((await get(`action=images&url=${LINK}&range=a`)).status).toBe(400);
  });

  it('tells which methods are allowed', async () => {
    const { base } = await start();
    const res = await fetch(`${base}/?action=info`, { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
  });

  it('blocks disguised private addresses too', async () => {
    const { get } = await start();
    for (const target of [
      'http://[::ffff:127.0.0.1]/x',
      'http://[::ffff:7f00:1]/x',
      'http://[::ffff:169.254.169.254]/x',
      'http://[64:ff9b::7f00:1]/x',
      'http://localhost./x',
      'http://[::]/x',
    ]) {
      const { status, body } = await get(`action=info&url=${encodeURIComponent(target)}`);
      expect([target, status]).toEqual([target, 400]);
      expect(body.success).toBe(false);
    }
  });

  it('blocks links to private and local addresses', async () => {
    const { get } = await start();
    for (const target of [
      'http://127.0.0.1/x',
      'http://localhost/x',
      'http://192.168.1.5/x',
      'http://169.254.169.254/latest',
      'http://[::1]/x',
      'http://10.0.0.1/x',
    ]) {
      const res = await get(`action=info&url=${encodeURIComponent(target)}`);
      expect(res.status, target).toBe(400);
    }
  });

  it('lets private addresses through only when allowPrivateHosts is on', async () => {
    const { get } = await start({ allowPrivateHosts: true });
    for (const target of ['http://127.0.0.1/x', 'http://192.168.1.5/x']) {
      const res = await get(`action=info&url=${encodeURIComponent(target)}`);
      expect(res.status, target).toBe(200);
    }
    const bad = await get(`action=info&url=${encodeURIComponent('ftp://127.0.0.1/x')}`);
    expect(bad.status).toBe(400);
  });

  it('only serves allowed hosts when configured', async () => {
    const { get } = await start({ allowedHosts: ['example.com'] });
    expect((await get(`action=info&url=${LINK}`)).status).toBe(200);
    const other = await get(`action=info&url=${encodeURIComponent('https://evil.test/v')}`);
    expect(other.status).toBe(403);
    expect(other.body.code).toBe('HOST_NOT_ALLOWED');
    expect((await get(`action=info&url=${encodeURIComponent('https://notexample.com/v')}`)).status).toBe(403);
  });

  it('requires the API key when configured', async () => {
    const { get } = await start({ apiKey: ['k1', 'k2'] });
    expect((await get(`action=info&url=${LINK}`)).status).toBe(401);
    expect((await get(`action=info&url=${LINK}&key=wrong`)).status).toBe(401);
    expect((await get(`action=info&url=${LINK}&key=k2`)).status).toBe(200);
    expect((await get(`action=info&url=${LINK}`, { 'x-api-key': 'k1' })).status).toBe(200);
  });

  it('only serves the actions that were enabled', async () => {
    const { get } = await start({ actions: ['info'] });
    expect((await get(`action=info&url=${LINK}`)).status).toBe(200);
    expect((await get(`action=raw&url=${LINK}`)).status).toBe(400);
  });

  it('maps engine errors to useful HTTP statuses', async () => {
    const { get } = await start();
    const res = await get(
      `action=stream&url=${encodeURIComponent('https://example.com/watch/abc123')}&type=audio&format=mp3`,
    );
    // The fake yt-dlp cannot download, so this must fail cleanly (never hang or crash the server).
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.success).toBe(false);
    expect((await get('')).status).toBe(200);
  });

  it('answers CORS only when enabled, and refuses non-GET methods', async () => {
    const off = await start();
    expect((await off.get('')).headers.get('access-control-allow-origin')).toBeNull();
    const on = await start({ cors: 'https://my.site' });
    expect((await on.get('')).headers.get('access-control-allow-origin')).toBe('https://my.site');
    const res = await fetch(`${on.base}/?action=info`, { method: 'POST' });
    expect(res.status).toBe(405);
    const preflight = await fetch(`${on.base}/`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
  });
});
