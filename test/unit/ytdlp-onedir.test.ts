import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { YtDlpNotFoundError } from '../../src/errors.js';
import { releaseAsset, releaseZip } from '../../src/ytdlp/platform.js';
import { resetScratch } from '../../src/ytdlp/scratch.js';
import { installYtDlp, resolveYtDlp, rollbackYtDlp, updateYtDlp } from '../../src/ytdlp/resolve.js';
import { isWindows } from '../helpers/fake-ytdlp.js';
import { makeZip } from '../helpers/zip.js';

const single = releaseAsset();
const zipped = releaseZip();
const supported = Boolean(single && zipped) && !isWindows;
const describeIf = supported ? describe : describe.skip;

const program = (version: string, body = '') =>
  `#!/usr/bin/env node\n${body}\nif (process.argv.includes('--version')) console.log('${version}');\n`;
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

interface Release {
  version: string;
  /** What the one-directory zip holds; false = the zip is not published at all. */
  zip?: Buffer | false;
  /** The checksum is published but the file itself is a 404. */
  zipMissing?: boolean;
  /** Make the published checksum of the zip wrong. */
  zipChecksum?: 'wrong';
  /** The single-file build. */
  single?: string;
}

function appZip(version: string, script = program(version)): Buffer {
  return makeZip([
    { name: '_internal/' },
    { name: '_internal/base.txt', data: 'library data' },
    { name: 'yt-dlp_fake', data: script, mode: 0o755 },
  ]);
}

function releaseFetch(release: Release) {
  const urls: string[] = [];
  const zip = release.zip === undefined ? appZip(release.version) : release.zip;
  const file = release.single ?? program(release.version);
  const impl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    if (url.endsWith('/releases/latest')) {
      return new Response(null, {
        status: 302,
        headers: { location: `https://github.com/yt-dlp/yt-dlp/releases/tag/${release.version}` },
      });
    }
    if (url.endsWith('/SHA2-256SUMS')) {
      const lines = [`${sha(file)}  ${single?.asset}`];
      if (zip) lines.push(`${release.zipChecksum === 'wrong' ? '1'.repeat(64) : sha(zip)}  ${zipped?.asset}`);
      return new Response(lines.join('\n') + '\n');
    }
    if (zip && !release.zipMissing && url.endsWith(`/${zipped?.asset}`))
      return new Response(new Uint8Array(zip));
    if (url.endsWith(`/${single?.asset}`)) return new Response(file);
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { fetch: impl, urls, zipRequests: () => urls.filter((u) => u.endsWith(`/${zipped?.asset}`)).length };
}

let cacheDir: string;
let bin: string;
const state = async () => JSON.parse(await readFile(path.join(bin, 'yt-dlp.json'), 'utf8'));
const env = { PATH: '' } as NodeJS.ProcessEnv;

beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), 'sf-onedir-'));
  bin = path.join(cacheDir, 'bin');
  resetScratch();
});
afterEach(async () => {
  resetScratch();
  await rm(cacheDir, { recursive: true, force: true });
});

describeIf('the one-directory yt-dlp build', () => {
  it('is installed by default, next to its _internal folder, and runs', async () => {
    const result = await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.12.12' }).fetch });
    expect(result).toMatchObject({ source: 'managed', version: '2026.12.12' });
    expect(result.path).toBe(path.join(bin, 'yt-dlp-app', 'yt-dlp_fake'));
    expect((await stat(path.join(bin, 'yt-dlp-app', '_internal', 'base.txt'))).isFile()).toBe(true);
    expect((await readdir(bin)).sort()).toEqual(['yt-dlp-app', 'yt-dlp.json']);
    expect(await state()).toMatchObject({ layout: 'onedir', entry: 'yt-dlp_fake', asset: zipped?.asset });
    expect((await resolveYtDlp({ cacheDir, env, autoUpdate: false })).path).toBe(result.path);
  });

  it('falls back to the single file when the zip is not published, and does not ask again for a week', async () => {
    const release = releaseFetch({ version: '2026.12.12', zipMissing: true });
    const result = await installYtDlp({ cacheDir, fetch: release.fetch });
    expect(result.path).toBe(path.join(bin, 'yt-dlp'));
    expect(await state()).toMatchObject({ layout: 'onefile' });
    expect((await state()).onedirFailedAt).toBeTypeOf('number');
    await installYtDlp({ cacheDir, fetch: release.fetch });
    expect(release.zipRequests()).toBe(1);
  });

  it('falls back when the zip does not match its checksum, is damaged, or does not run', async () => {
    for (const release of [
      { version: '2026.12.12', zipChecksum: 'wrong' as const },
      { version: '2026.12.12', zip: Buffer.from('this is not a zip') },
      { version: '2026.12.12', zip: appZip('2026.12.12', '#!/bin/sh\nexit 3\n') },
    ]) {
      await rm(bin, { recursive: true, force: true });
      const result = await installYtDlp({ cacheDir, fetch: releaseFetch(release).fetch });
      expect(result.path).toBe(path.join(bin, 'yt-dlp'));
      expect((await readdir(bin)).sort()).toEqual(['yt-dlp', 'yt-dlp.json']);
    }
  });

  it('can be told to use only the single file, or only the folder', async () => {
    const release = releaseFetch({ version: '2026.12.12' });
    const onefile = await installYtDlp({ cacheDir, fetch: release.fetch, layout: 'onefile' });
    expect(onefile.path).toBe(path.join(bin, 'yt-dlp'));
    expect(release.zipRequests()).toBe(0);
    await rm(bin, { recursive: true, force: true });
    await expect(
      installYtDlp({
        cacheDir,
        fetch: releaseFetch({ version: '2026.12.12', zip: false }).fetch,
        layout: 'onedir',
      }),
    ).rejects.toBeInstanceOf(YtDlpNotFoundError);
    await rm(bin, { recursive: true, force: true });
    const viaEnv = await installYtDlp({
      cacheDir,
      fetch: release.fetch,
      env: { STREAMFETCH_YTDLP_LAYOUT: 'onefile' },
    });
    expect(viaEnv.path).toBe(path.join(bin, 'yt-dlp'));
  });

  it('keeps the previous version as a backup after an update and can go back to it', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    const updated = await updateYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.12.12' }).fetch });
    expect(updated).toMatchObject({ updated: true, version: '2026.12.12', previous: '2026.11.23' });
    expect((await readdir(bin)).sort()).toEqual(['prev-yt-dlp-app', 'yt-dlp-app', 'yt-dlp.json']);
    expect(await state()).toMatchObject({ previous: '2026.11.23', previousLayout: 'onedir' });
    const back = await rollbackYtDlp({ cacheDir });
    expect(back).toMatchObject({ version: '2026.11.23', path: path.join(bin, 'yt-dlp-app', 'yt-dlp_fake') });
    expect((await readdir(bin)).sort()).toEqual(['yt-dlp-app', 'yt-dlp.json']);
    await expect(rollbackYtDlp({ cacheDir })).rejects.toBeInstanceOf(YtDlpNotFoundError);
  });

  it('leaves a working install alone when the new zip is bad, and never switches it to the single file', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    const bad = releaseFetch({ version: '2026.12.12', zip: appZip('2026.12.12', '#!/bin/sh\nexit 3\n') });
    await expect(updateYtDlp({ cacheDir, fetch: bad.fetch })).rejects.toBeInstanceOf(YtDlpNotFoundError);
    const resolved = await resolveYtDlp({ cacheDir, env, autoUpdate: false });
    expect(resolved).toMatchObject({
      version: '2026.11.23',
      path: path.join(bin, 'yt-dlp-app', 'yt-dlp_fake'),
    });
    expect((await readdir(bin)).sort()).toEqual(['yt-dlp-app', 'yt-dlp.json']);
  });

  it('moves an existing single-file install to the folder build, keeping the old one as a backup', async () => {
    const old = releaseFetch({ version: '2026.12.12', zip: false });
    await installYtDlp({ cacheDir, fetch: old.fetch });
    // The zip appears later (or the earlier failure is old enough to be tried again).
    await writeFile(
      path.join(bin, 'yt-dlp.json'),
      JSON.stringify({ ...(await state()), onedirFailedAt: undefined }),
    );
    const now = releaseFetch({ version: '2026.12.12' });
    const resolved = await resolveYtDlp({ cacheDir, env, fetch: now.fetch });
    expect(resolved.path).toBe(path.join(bin, 'yt-dlp-app', 'yt-dlp_fake'));
    expect((await readdir(bin)).sort()).toEqual(['prev-yt-dlp', 'yt-dlp-app', 'yt-dlp.json']);
    expect(await state()).toMatchObject({ layout: 'onedir', previousLayout: 'onefile' });
    expect(await rollbackYtDlp({ cacheDir })).toMatchObject({ path: path.join(bin, 'yt-dlp') });
    expect((await readdir(bin)).sort()).toEqual(['yt-dlp', 'yt-dlp.json']);
  });

  it('does not touch the network for the move when automatic updates are off', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.12.12', zip: false }).fetch });
    await writeFile(
      path.join(bin, 'yt-dlp.json'),
      JSON.stringify({ ...(await state()), onedirFailedAt: undefined }),
    );
    const release = releaseFetch({ version: '2026.12.12' });
    const resolved = await resolveYtDlp({ cacheDir, env, fetch: release.fetch, autoUpdate: false });
    expect(resolved.path).toBe(path.join(bin, 'yt-dlp'));
    expect(release.urls).toEqual([]);
  });

  it('switches to the folder build when the single file cannot unpack itself here', async () => {
    const pyi = [
      '#!/bin/sh',
      'echo "[PYI-9:ERROR] Failed to extract entry: libx.so: decompression resulted in return code -1!" >&2',
      'exit 1',
    ].join('\n');
    await writeFile(path.join(cacheDir, 'seed'), '');
    await installYtDlp({
      cacheDir,
      fetch: releaseFetch({ version: '2026.12.12', zip: false, single: program('2026.12.12') }).fetch,
    });
    await writeFile(path.join(bin, 'yt-dlp'), pyi, { mode: 0o755 });
    const resolved = await resolveYtDlp({
      cacheDir,
      env,
      fetch: releaseFetch({ version: '2026.12.12' }).fetch,
    });
    expect(resolved.path).toBe(path.join(bin, 'yt-dlp-app', 'yt-dlp_fake'));
    expect(resolved.version).toBe('2026.12.12');
  });
});
