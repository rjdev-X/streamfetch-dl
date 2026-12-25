import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pc from 'picocolors';
import { AUDIO_ENCODER } from '../ffmpeg/commands.js';
import { probeFfmpeg } from '../ffmpeg/run.js';
import { isStreamFetchError } from '../errors.js';
import { StreamFetch } from '../StreamFetch.js';
import type { StreamFetchOptions } from '../types.js';
import { defaultCacheDir } from '../utils/fs.js';
import { needsUnpack, scratchRoot } from '../ytdlp/scratch.js';
import { table } from './output.js';

const PROBE_VIDEO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

type Status = 'ok' | 'warn' | 'fail';

const MARK: Record<Status, string> = { ok: pc.green('✔'), warn: pc.yellow('!'), fail: pc.red('✖') };

export async function runDoctor(
  version: string,
  instance: StreamFetchOptions,
  offline: boolean,
): Promise<number> {
  const rows: string[][] = [];
  let failed = false;
  const add = (status: Status, name: string, detail: string) => {
    if (status === 'fail') failed = true;
    rows.push([MARK[status], name, detail]);
  };

  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  add(
    major > 22 || (major === 22 && minor >= 12) ? 'ok' : 'fail',
    'node',
    `${process.version} (needs >= 22.12)`,
  );
  add('ok', 'streamfetch-dl', version);
  add('ok', 'platform', `${process.platform} ${process.arch} (${os.release()})`);

  const yt = new StreamFetch(instance);
  try {
    const ffmpeg = await yt.resolveFfmpeg();
    add('ok', 'ffmpeg', `${ffmpeg.path} (${ffmpeg.source})`);
    const caps = await probeFfmpeg(ffmpeg.path);
    add('ok', 'ffmpeg version', caps.version);
    const wanted = [...new Set([...Object.values(AUDIO_ENCODER), 'libx264', 'libvpx-vp9'])];
    const missing = wanted.filter((e) => !caps.encoders.has(e));
    add(
      missing.length ? 'warn' : 'ok',
      'encoders',
      missing.length ? `missing: ${missing.join(', ')}` : wanted.join(', '),
    );
  } catch (error) {
    add(
      'fail',
      'ffmpeg',
      isStreamFetchError(error) ? `${error.message}\n  → ${error.hint ?? ''}` : String(error),
    );
  }

  const cacheDir = instance.cacheDir === false ? 'disabled' : (instance.cacheDir ?? defaultCacheDir());
  add('ok', 'cache dir', cacheDir);
  try {
    const dir = await mkdtemp(path.join(instance.tempDir ?? os.tmpdir(), 'streamfetch-dl-doctor-'));
    await rm(dir, { recursive: true, force: true });
    add('ok', 'temp dir', instance.tempDir ?? os.tmpdir());
  } catch (error) {
    add('fail', 'temp dir', `not writable: ${(error as Error).message}`);
  }

  // A single-file yt-dlp unpacks about 90 MB into a temp folder every time it starts (a RAM disk is often too small);
  // the one-directory build streamfetch-dl installs by default does not.
  if (!instance.extractor) {
    const engine = await yt.getEngine().catch(() => undefined);
    if (engine && !needsUnpack(engine.path)) {
      add('ok', 'engine start', 'no unpacking needed, any number of downloads can run at once');
    } else if (engine) {
      const unpack = scratchRoot();
      const unpackMiB = unpack.freeBytes === undefined ? undefined : Math.round(unpack.freeBytes / 1048576);
      add(
        unpackMiB !== undefined && unpackMiB < 200 ? 'warn' : 'ok',
        'engine unpack dir',
        `${unpack.dir}${unpackMiB === undefined ? '' : ` (${unpackMiB} MB free, each running copy needs about 150 MB)`}`,
      );
    }
  }

  add('ok', 'proxy', instance.proxy ? withoutCredentials(instance.proxy) : 'none');

  try {
    const details = await yt.describeExtractor();
    for (const [key, value] of Object.entries(details)) add('ok', key, value);
  } catch (error) {
    add('fail', 'extractor', (error as Error).message);
  }

  if (offline) {
    add('warn', 'gallery-dl', 'not checked (offline)');
  } else {
    try {
      const gallery = await yt.getGalleryEngine();
      add('ok', 'gallery-dl', `${gallery.version} (${gallery.source}) - pictures from hundreds of sites`);
    } catch (error) {
      add('warn', 'gallery-dl', `unavailable: ${(error as Error).message} (only needed for pictures)`);
    }
  }

  if (!offline) {
    for (const [name, url, expected] of [
      ['youtube.com', 'https://www.youtube.com/generate_204', 204],
      ['github.com', 'https://github.com/yt-dlp/yt-dlp/releases/latest', 200],
    ] as const) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'manual' });
        const ok = response.status === expected || (name === 'github.com' && response.status === 302);
        add(ok ? 'ok' : 'warn', name, `HTTP ${response.status}`);
      } catch (error) {
        add(name === 'github.com' ? 'warn' : 'fail', name, `unreachable: ${(error as Error).message}`);
      }
    }
    try {
      const info = await yt.getInfo(PROBE_VIDEO, { signal: AbortSignal.timeout(30_000) });
      const tallest = Math.max(0, ...info.qualities.map((q) => q.height));
      add(
        info.formats.length ? 'ok' : 'warn',
        'extraction',
        `${info.formats.length} formats, up to ${tallest ? `${tallest}p` : 'audio only'} (${info.extractor})`,
      );
    } catch (error) {
      const code = isStreamFetchError(error) ? ` [${error.code}]` : '';
      const hint = isStreamFetchError(error) && error.hint ? `\n  → ${error.hint}` : '';
      add('fail', 'extraction', `${(error as Error).message}${code}${hint}`);
    }
  }

  await yt.close();
  process.stdout.write(`${table(rows)}\n`);
  return failed ? 1 : 0;
}

/** Exclude proxy credentials from diagnostic output. */
function withoutCredentials(proxy: string): string {
  try {
    const url = new URL(proxy);
    return `${url.protocol}//${url.host}`;
  } catch {
    return 'invalid URL';
  }
}
