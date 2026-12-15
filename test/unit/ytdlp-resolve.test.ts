import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { YtDlpNotFoundError } from '../../src/errors.js';
import { releaseAsset } from '../../src/ytdlp/platform.js';
import {
  installYtDlp,
  latestTag,
  resolveYtDlp,
  rollbackYtDlp,
  updateYtDlp,
} from '../../src/ytdlp/resolve.js';
import { createFakeYtDlp, isWindows } from '../helpers/fake-ytdlp.js';

const asset = releaseAsset();
const supported = Boolean(asset) && !isWindows;
const describeIf = supported ? describe : describe.skip;

/** A tiny executable that answers --version, standing in for the downloaded standalone binary. */
const script = (version: string) =>
  `#!/usr/bin/env node\nif (process.argv.includes('--version')) console.log('${version}');\n`;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function releaseFetch(options: {
  version: string;
  tag?: string;
  tamper?: boolean;
  sums?: boolean;
  broken?: boolean;
}): {
  fetch: typeof fetch;
  urls: string[];
} {
  const urls: string[] = [];
  const body = options.broken ? '#!/usr/bin/env node\nprocess.exit(1);\n' : script(options.version);
  const impl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    if (url.endsWith('/releases/latest')) {
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://github.com/yt-dlp/yt-dlp/releases/tag/${options.tag ?? options.version}`,
        },
      });
    }
    if (url.endsWith('/SHA2-256SUMS')) {
      if (options.sums === false) return new Response('', { status: 404 });
      return new Response(
        `${sha(options.tamper ? 'other' : body)}  ${asset?.asset}\n${'0'.repeat(64)}  other-asset\n`,
      );
    }
    if (url.endsWith(`/${asset?.asset}`)) return new Response(body);
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { fetch: impl, urls };
}

describeIf('yt-dlp installation', () => {
  let cacheDir: string;
  beforeEach(async () => {
    cacheDir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-dl-install-'));
  });
  afterEach(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  it('downloads, verifies the checksum, installs atomically and runs the result', async () => {
    const { fetch: fakeFetch, urls } = releaseFetch({ version: '2026.11.23' });
    const result = await installYtDlp({ cacheDir, fetch: fakeFetch });
    expect(result).toMatchObject({ source: 'managed', version: '2026.11.23' });
    expect(result.path).toBe(path.join(cacheDir, 'bin', 'yt-dlp'));
    expect(urls.some((u) => u.includes('/releases/latest/download/'))).toBe(true);
    // No temporary files are left behind, only the binary and its state file.
    expect((await readdir(path.join(cacheDir, 'bin'))).sort()).toEqual(['yt-dlp', 'yt-dlp.json']);
  });

  it('refuses a binary whose checksum does not match', async () => {
    const { fetch: fakeFetch } = releaseFetch({ version: '2026.11.23', tamper: true });
    await expect(installYtDlp({ cacheDir, fetch: fakeFetch })).rejects.toThrow(/checksum mismatch/);
    expect(await readdir(path.join(cacheDir, 'bin'))).toEqual([]);
  });

  it('refuses to install without a published checksum', async () => {
    const { fetch: fakeFetch } = releaseFetch({ version: '2026.11.23', sums: false });
    await expect(installYtDlp({ cacheDir, fetch: fakeFetch })).rejects.toBeInstanceOf(YtDlpNotFoundError);
  });

  it('reads the latest tag from the redirect and installs from the nightly repo on request', async () => {
    const { fetch: fakeFetch, urls } = releaseFetch({ version: '2026.11.30.123', tag: '2026.11.30.123' });
    expect(await latestTag('nightly', fakeFetch)).toBe('2026.11.30.123');
    await installYtDlp({ cacheDir, fetch: fakeFetch, channel: 'nightly' });
    expect(urls.some((u) => u.includes('yt-dlp-nightly-builds'))).toBe(true);
  });

  it('updates only when a newer release exists', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    const same = await updateYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    expect(same).toMatchObject({ updated: false, version: '2026.11.23' });
    const newer = await updateYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.12.01' }).fetch });
    expect(newer).toMatchObject({ updated: true, version: '2026.12.01', previous: '2026.11.23' });
  });

  it('keeps the working yt-dlp when a new build does not run', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    const broken = releaseFetch({ version: '2026.12.01', broken: true }).fetch;
    await expect(updateYtDlp({ cacheDir, fetch: broken })).rejects.toBeInstanceOf(YtDlpNotFoundError);
    const resolved = await resolveYtDlp({ cacheDir, env: { PATH: '' }, autoUpdate: false });
    expect(resolved.version).toBe('2026.11.23');
    expect((await readdir(path.join(cacheDir, 'bin'))).sort()).toEqual(['yt-dlp', 'yt-dlp.json']);
  });

  it('keeps the previous version after an update and can roll back to it', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    await updateYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.12.01' }).fetch });
    const dir = path.join(cacheDir, 'bin');
    expect((await readdir(dir)).sort()).toEqual(['prev-yt-dlp', 'yt-dlp', 'yt-dlp.json']);
    expect(JSON.parse(await readFile(path.join(dir, 'yt-dlp.json'), 'utf8')).previous).toBe('2026.11.23');
    expect(await rollbackYtDlp({ cacheDir })).toMatchObject({ version: '2026.11.23' });
    await expect(rollbackYtDlp({ cacheDir })).rejects.toBeInstanceOf(YtDlpNotFoundError);
  });

  it('restores the backup when the managed binary is broken', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    await updateYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.12.01' }).fetch });
    await writeFile(path.join(cacheDir, 'bin', 'yt-dlp'), '#!/usr/bin/env node\nprocess.exit(1);\n', {
      mode: 0o755,
    });
    const resolved = await resolveYtDlp({ cacheDir, env: { PATH: '' }, autoUpdate: false });
    expect(resolved.version).toBe('2026.11.23');
  });

  it('checks for updates daily by default and weekly on request', async () => {
    await installYtDlp({ cacheDir, fetch: releaseFetch({ version: '2026.11.23' }).fetch });
    const state = path.join(cacheDir, 'bin', 'yt-dlp.json');
    const age = async (days: number) => {
      const json = JSON.parse(await readFile(state, 'utf8'));
      json.checkedAt = Date.now() - days * 24 * 3600 * 1000;
      await writeFile(state, JSON.stringify(json));
      await utimes(state, new Date(), new Date());
    };
    await age(2);
    const daily = releaseFetch({ version: '2026.12.01' });
    expect((await resolveYtDlp({ cacheDir, env: { PATH: '' }, fetch: daily.fetch })).version).toBe(
      '2026.12.01',
    );
    await age(2);
    const weekly = releaseFetch({ version: '2026.12.05' });
    await resolveYtDlp({ cacheDir, env: { PATH: '' }, fetch: weekly.fetch, autoUpdate: 'weekly' });
    expect(weekly.urls).toEqual([]);
  });

  it('installs automatically when nothing is found, but not when told not to', async () => {
    const empty = { PATH: '' } as NodeJS.ProcessEnv;
    await expect(resolveYtDlp({ cacheDir, env: empty, autoInstall: false })).rejects.toBeInstanceOf(
      YtDlpNotFoundError,
    );
    const resolved = await resolveYtDlp({
      cacheDir,
      env: empty,
      fetch: releaseFetch({ version: '2026.11.23' }).fetch,
    });
    expect(resolved).toMatchObject({ source: 'managed', version: '2026.11.23' });
  });
});

describeIf('yt-dlp resolution order', () => {
  it('prefers an explicit path, then the environment, over everything else', async () => {
    const explicit = await createFakeYtDlp({});
    const viaEnv = await createFakeYtDlp({});
    const a = await resolveYtDlp({ path: explicit.path, env: { STREAMFETCH_YTDLP_PATH: viaEnv.path } });
    expect(a).toMatchObject({ path: explicit.path, source: 'option' });
    const b = await resolveYtDlp({ env: { STREAMFETCH_YTDLP_PATH: viaEnv.path } });
    expect(b).toMatchObject({ path: viaEnv.path, source: 'env' });
  });

  it('reports a broken explicit path instead of falling back silently', async () => {
    await expect(resolveYtDlp({ path: '/no/such/yt-dlp' })).rejects.toThrow(/does not run/);
  });

  it('uses a recent yt-dlp found on PATH', async () => {
    const fake = await createFakeYtDlp({});
    const dir = path.dirname(fake.path);
    const recent = await resolveYtDlp({
      env: { PATH: dir },
      cacheDir: await mkdtemp(path.join(os.tmpdir(), 'tp-c-')),
      autoInstall: false,
    });
    expect(recent).toMatchObject({ path: fake.path, source: 'path' });
  });
});
