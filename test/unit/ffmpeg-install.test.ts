import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FfmpegNotFoundError } from '../../src/errors.js';
import { FFMPEG_RELEASE, ffmpegTarget, installFfmpeg } from '../../src/ffmpeg/install.js';
import { resolveFfmpeg } from '../../src/ffmpeg/resolve.js';

// As if `npm install --omit=optional` had skipped the bundled binary.
vi.mock('ffmpeg-static', () => ({ default: undefined }));

const target = ffmpegTarget();
const supported = Boolean(target) && process.platform !== 'win32';
const describeIf = supported ? describe : describe.skip;

const FAKE = '#!/bin/sh\necho "ffmpeg version 7.0-test Copyright (c) the FFmpeg developers"\n';

function download(body: Buffer, status = 200) {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    urls.push(String(input instanceof Request ? input.url : input));
    return status === 200 ? new Response(new Uint8Array(body)) : new Response('nope', { status });
  }) as typeof fetch;
  return { fetch: impl, urls };
}

let cacheDir: string;
let bin: string;
const gz = gzipSync(FAKE);
const checksums = () => ({ [target?.key as string]: createHash('sha256').update(gz).digest('hex') });

beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), 'sf-ffinstall-'));
  bin = path.join(cacheDir, 'bin');
});
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

describeIf('downloading ffmpeg when nothing else is there', () => {
  it('downloads the pinned release, checks it, unpacks it and runs it', async () => {
    const { fetch: fakeFetch, urls } = download(gz);
    const file = await installFfmpeg({ cacheDir, fetch: fakeFetch, checksums: checksums() });
    expect(file).toBe(path.join(bin, 'ffmpeg'));
    expect(urls).toEqual([
      `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}/${target?.name}`,
    ]);
    expect(await readdir(bin)).toEqual(['ffmpeg']);
  });

  it('honours FFMPEG_BINARIES_URL for mirrors', async () => {
    const { fetch: fakeFetch, urls } = download(gz);
    await installFfmpeg({
      cacheDir,
      fetch: fakeFetch,
      checksums: checksums(),
      env: { FFMPEG_BINARIES_URL: 'https://mirror.example/ff/' },
    });
    expect(urls[0]).toBe(`https://mirror.example/ff/${FFMPEG_RELEASE}/${target?.name}`);
  });

  it('refuses a download with the wrong checksum, a failed download, and a build that does not run', async () => {
    const wrong = { [target?.key as string]: '0'.repeat(64) };
    await expect(installFfmpeg({ cacheDir, fetch: download(gz).fetch, checksums: wrong })).rejects.toThrow(
      /checksum mismatch/,
    );
    await expect(
      installFfmpeg({ cacheDir, fetch: download(gz, 404).fetch, checksums: checksums() }),
    ).rejects.toBeInstanceOf(FfmpegNotFoundError);
    const broken = gzipSync('#!/bin/sh\nexit 1\n');
    await expect(
      installFfmpeg({
        cacheDir,
        fetch: download(broken).fetch,
        checksums: { [target?.key as string]: createHash('sha256').update(broken).digest('hex') },
      }),
    ).rejects.toThrow(/does not run/);
    // Nothing half-finished is left behind.
    expect(await readdir(bin)).toEqual([]);
  });

  it('is used by resolveFfmpeg only after the option, the environment and PATH', async () => {
    const explicit = path.join(cacheDir, 'mine');
    await writeFile(explicit, FAKE);
    await chmod(explicit, 0o755);
    const none = download(gz);
    expect(await resolveFfmpeg(explicit, { PATH: '' }, { cacheDir, fetch: none.fetch })).toEqual({
      path: explicit,
      source: 'option',
    });
    const dir = await mkdtemp(path.join(cacheDir, 'p-'));
    await writeFile(path.join(dir, 'ffmpeg'), FAKE);
    await chmod(path.join(dir, 'ffmpeg'), 0o755);
    expect(await resolveFfmpeg(undefined, { PATH: dir }, { cacheDir, fetch: none.fetch })).toMatchObject({
      source: 'path',
    });
    expect(none.urls).toEqual([]);
  });

  it('downloads once and reuses the copy afterwards', async () => {
    const first = download(gz);
    // resolveFfmpeg checks the real pinned checksums, so the test serves a build the pins would refuse...
    await expect(resolveFfmpeg(undefined, { PATH: '' }, { cacheDir, fetch: first.fetch })).rejects.toThrow(
      /could not be downloaded.*checksum mismatch/,
    );
    // ...and with the build in place (as an earlier download would have left it) it is found without any network.
    await installFfmpeg({ cacheDir, fetch: download(gz).fetch, checksums: checksums() });
    const second = download(gz);
    expect(await resolveFfmpeg(undefined, { PATH: '' }, { cacheDir, fetch: second.fetch })).toEqual({
      path: path.join(bin, 'ffmpeg'),
      source: 'managed',
    });
    expect(second.urls).toEqual([]);
  });

  it('does not download when told not to, or when there is no cache folder', async () => {
    const never = download(gz);
    const refused = await resolveFfmpeg(
      undefined,
      { PATH: '' },
      { cacheDir, autoInstall: false, fetch: never.fetch },
    ).catch((error: unknown) => error as FfmpegNotFoundError);
    expect(refused).toBeInstanceOf(FfmpegNotFoundError);
    expect((refused as FfmpegNotFoundError).hint).toMatch(/ffmpegAutoInstall: false/);
    await expect(
      resolveFfmpeg(undefined, { PATH: '' }, { cacheDir: false, fetch: never.fetch }),
    ).rejects.toBeInstanceOf(FfmpegNotFoundError);
    expect(never.urls).toEqual([]);
  });
});

describe('which ffmpeg build is used', () => {
  it('maps platforms to the pinned builds', () => {
    expect(ffmpegTarget('linux', 'x64')?.name).toBe('ffmpeg-linux-x64.gz');
    expect(ffmpegTarget('darwin', 'arm64')?.name).toBe('ffmpeg-darwin-arm64.gz');
    expect(ffmpegTarget('win32', 'x64')).toMatchObject({ name: 'ffmpeg-win32-x64.gz', binary: 'ffmpeg.exe' });
    expect(ffmpegTarget('win32', 'arm64')?.key).toBe('win32-x64');
    expect(ffmpegTarget('freebsd', 'x64')).toBeUndefined();
  });
});
