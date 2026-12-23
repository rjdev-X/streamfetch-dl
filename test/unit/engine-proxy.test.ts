import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StreamFetch } from '../../src/StreamFetch.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((run) => run()));
});

describe('engine downloads and the proxy option', () => {
  it('goes through the proxy when it has to download yt-dlp', async () => {
    const seen: string[] = [];
    const proxy = http.createServer();
    proxy.on('connect', (req, socket) => {
      seen.push(req.url ?? '');
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => proxy.close(resolve)));
    const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'sf-proxy-'));
    cleanups.push(() => rm(cacheDir, { recursive: true, force: true }));

    const client = new StreamFetch({
      cacheDir,
      ytdlpAutoInstall: true,
      ytdlpAutoUpdate: false,
      cookies: false,
      proxy: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    });
    cleanups.push(() => client.close());
    await expect(client.getEngine()).rejects.toThrow();
    expect(seen.some((target) => target.includes('github.com'))).toBe(true);
  });
});
