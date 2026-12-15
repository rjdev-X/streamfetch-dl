import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StreamFetch } from '../../src/index.js';

// Live YouTube checks run separately from npm test.

const TARGETS = {
  // "Me at the zoo" — 19 s, the first YouTube upload.
  short: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
  // Big Buck Bunny (Blender Foundation, CC BY 3.0) — 4K60, long.
  hq: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
};

describe('live canary', () => {
  let yt: StreamFetch;
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-dl-canary-'));
    yt = await StreamFetch.create({
      ...(process.env.STREAMFETCH_CANARY_COOKIES ? { cookies: process.env.STREAMFETCH_CANARY_COOKIES } : {}),
    });
  });

  afterAll(async () => {
    await yt.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('extracts metadata and downloadable formats', async () => {
    const info = await yt.getInfo(TARGETS.hq);
    expect(info.title).toMatch(/Big Buck Bunny/i);
    expect(info.durationSec).toBeGreaterThan(600);
    expect(info.formats.length).toBeGreaterThan(0);
    expect(info.qualities[0]?.height).toBeGreaterThanOrEqual(1080);
  });

  it('downloads and merges a short video', async () => {
    const result = await yt.download(TARGETS.short, { quality: '360p', outputDir: dir });
    expect((await stat(result.path)).size).toBeGreaterThan(100_000);
  });

  it('downloads audio as mp3', async () => {
    const result = await yt.download(TARGETS.short, { type: 'audio', audioFormat: 'mp3', outputDir: dir });
    expect(result.path.endsWith('.mp3')).toBe(true);
    expect((await stat(result.path)).size).toBeGreaterThan(50_000);
  });

  it('searches and resolves a playlist-free result', async () => {
    const results = await yt.search('big buck bunny blender', { limit: 3 });
    expect(results.entries.length).toBeGreaterThan(0);
  });

  it('downloads a large stream fully (catches mid-file 403s and throttling)', async () => {
    const result = await yt.download(TARGETS.hq, { type: 'audio', audioFormat: 'original', outputDir: dir });
    expect(result.audio?.contentLength).toBe(result.sizeBytes);
  });
});
