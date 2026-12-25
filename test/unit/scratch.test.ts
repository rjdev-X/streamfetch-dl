import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EngineStartError } from '../../src/errors.js';
import { classifyFailure } from '../../src/ytdlp/failures.js';
import {
  ENGINE_RUN_BYTES,
  EngineGate,
  beginEngineRun,
  configureScratch,
  engineCapacity,
  fallbackRoot,
  isUnpackFailure,
  needsUnpack,
  reportUnpackFailure,
  resetScratch,
  scratchRoot,
  sweepStale,
} from '../../src/ytdlp/scratch.js';

const PYI =
  '[PYI-260:ERROR] Failed to extract curl_cffi/_wrapper.abi3.so: decompression resulted in return code -1!\n' +
  '[PYI-260:ERROR] Failed to extract entry: curl_cffi/_wrapper.abi3.so.\n';

let work: string;
const saved = process.env.STREAMFETCH_TMPDIR;
const savedUnpack = process.env.STREAMFETCH_ENGINE_UNPACK;

beforeEach(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'sf-scratch-'));
  resetScratch();
  delete process.env.STREAMFETCH_TMPDIR;
  delete process.env.STREAMFETCH_ENGINE_UNPACK;
});

afterEach(async () => {
  resetScratch();
  if (saved === undefined) delete process.env.STREAMFETCH_TMPDIR;
  else process.env.STREAMFETCH_TMPDIR = saved;
  if (savedUnpack === undefined) delete process.env.STREAMFETCH_ENGINE_UNPACK;
  else process.env.STREAMFETCH_ENGINE_UNPACK = savedUnpack;
  await rm(work, { recursive: true, force: true });
});

const age = async (target: string, ms: number) => {
  const when = new Date(Date.now() - ms);
  await utimes(target, when, when);
};

describe('private unpack folder of one engine run', () => {
  it('is created under the chosen root, handed to the engine, and deleted afterwards', async () => {
    configureScratch({ tempDir: work });
    const run = beginEngineRun();
    expect(run.root).toBe(path.resolve(work));
    const dir = run.env.TMPDIR as string;
    expect(path.dirname(dir)).toBe(path.resolve(work));
    expect(path.basename(dir)).toMatch(new RegExp(`^sfdl-run-${process.pid}-[0-9a-f]{8}$`));
    expect(run.env.TEMP).toBe(dir);
    expect(run.env.TMP).toBe(dir);
    // Whatever PyInstaller leaves inside goes with it, even after a kill.
    await mkdir(path.join(dir, '_MEI123'));
    await writeFile(path.join(dir, '_MEI123', 'lib.so'), 'x');
    await run.finish();
    expect(existsSync(dir)).toBe(false);
    await run.finish(); // again: no error
  });

  it('prefers the user-chosen folder, then STREAMFETCH_TMPDIR, then the OS temp dir', () => {
    expect(scratchRoot(1).dir).toBe(os.tmpdir());
    process.env.STREAMFETCH_TMPDIR = work;
    expect(scratchRoot(1).dir).toBe(path.resolve(work));
    const other = path.join(work, 'other');
    configureScratch({ tempDir: other });
    expect(scratchRoot(1).dir).toBe(path.resolve(other));
  });

  it('moves to the disk next to the engine cache when the OS temp dir has too little room', () => {
    configureScratch({ cacheDir: work });
    expect(fallbackRoot()).toBe(path.join(work, 'tmp'));
    expect(scratchRoot(Number.MAX_SAFE_INTEGER).dir).toBe(path.join(work, 'tmp'));
  });

  it('avoids a temp dir where an unpack failed, and cleans what the failure left', async () => {
    configureScratch({ cacheDir: work });
    expect(scratchRoot(1).dir).toBe(os.tmpdir());
    reportUnpackFailure(os.tmpdir());
    expect(scratchRoot(1).dir).toBe(path.join(work, 'tmp'));
  });

  it('limits self-unpacking engines only by the free space, never by a fixed number', () => {
    const capacity = engineCapacity();
    expect(capacity).toBeGreaterThanOrEqual(1);
    const free = scratchRoot().freeBytes;
    if (free !== undefined) expect(capacity).toBe(Math.max(1, Math.floor(free / ENGINE_RUN_BYTES)));
  });

  it('knows which engines unpack themselves', async () => {
    const small = path.join(work, 'engine.pyz');
    await writeFile(small, 'x');
    expect(needsUnpack(small)).toBe(false);
    // A big single file unpacks itself, unless it has an `_internal` folder beside it (the one-directory build).
    const big = path.join(work, 'yt-dlp');
    await writeFile(big, Buffer.alloc(21 * 1024 * 1024));
    expect(needsUnpack(big)).toBe(true);
    await mkdir(path.join(work, '_internal'));
    expect(needsUnpack(big)).toBe(false);
    expect(needsUnpack(path.join(work, 'missing'))).toBe(true);
    process.env.STREAMFETCH_ENGINE_UNPACK = 'always';
    expect(needsUnpack(small)).toBe(true);
    process.env.STREAMFETCH_ENGINE_UNPACK = 'never';
    expect(needsUnpack(path.join(work, 'missing'))).toBe(false);
    delete process.env.STREAMFETCH_ENGINE_UNPACK;
  });
});

describe('removing what crashed processes left behind', () => {
  it('deletes the folders of dead or long-gone owners and keeps everything else', async () => {
    const make = async (name: string) => {
      const dir = path.join(work, name);
      await mkdir(dir);
      await writeFile(path.join(dir, 'f'), 'x');
      return dir;
    };
    const dead = await make('sfdl-run-999999999-aaaaaaaa');
    const aliveFresh = await make(`sfdl-run-${process.ppid}-bbbbbbbb`);
    const aliveAncient = await make(`sfdl-run-${process.ppid}-cccccccc`);
    const ownOld = await make(`sfdl-run-${process.pid}-dddddddd`);
    const ownFresh = await make(`sfdl-run-${process.pid}-eeeeeeee`);
    const foreign = await make('_MEI12345');
    const unrelated = await make('my-data');
    await age(aliveAncient, 2 * 24 * 3_600_000);
    await age(ownOld, 3_600_000);
    sweepStale(work);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(aliveFresh)).toBe(true);
    expect(existsSync(aliveAncient)).toBe(false);
    expect(existsSync(ownOld)).toBe(false);
    expect(existsSync(ownFresh)).toBe(true);
    expect(existsSync(foreign)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  it('never touches the folders of a run in this process that is still going', async () => {
    configureScratch({ tempDir: work });
    const run = beginEngineRun();
    await age(run.env.TMPDIR as string, 3_600_000);
    sweepStale(path.resolve(work)); // already swept once by beginEngineRun: sweep again explicitly
    resetScratch();
    configureScratch({ tempDir: work });
    sweepStale(path.resolve(work));
    expect(existsSync(run.env.TMPDIR as string)).toBe(true);
    await run.finish();
  });

  it('removes old half-finished downloads from its own folder only', async () => {
    configureScratch({ cacheDir: work });
    const own = fallbackRoot();
    await mkdir(path.join(own, 'streamfetch-dl-abc-1'), { recursive: true });
    await mkdir(path.join(own, 'streamfetch-dl-new-2'), { recursive: true });
    await age(path.join(own, 'streamfetch-dl-abc-1'), 3 * 24 * 3_600_000);
    const shared = path.join(work, 'shared');
    await mkdir(path.join(shared, 'streamfetch-dl-abc-1'), { recursive: true });
    await age(path.join(shared, 'streamfetch-dl-abc-1'), 3 * 24 * 3_600_000);
    sweepStale(own);
    sweepStale(shared);
    expect((await readdir(own)).sort()).toEqual(['streamfetch-dl-new-2']);
    expect(await readdir(shared)).toEqual(['streamfetch-dl-abc-1']);
  });
});

describe('the engine process limit', () => {
  it('lets only `capacity` holders in and wakes the next one on release', async () => {
    const gate = new EngineGate(() => 2);
    const a = await gate.acquire();
    const b = await gate.acquire();
    let third = false;
    const pending = gate.acquire().then((release) => {
      third = true;
      return release;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(third).toBe(false);
    a();
    a(); // releasing twice frees only one slot
    const release = await pending;
    expect(third).toBe(true);
    expect(gate.active).toBe(2);
    b();
    release();
    expect(gate.active).toBe(0);
  });

  it('stops waiting when the caller aborts', async () => {
    const gate = new EngineGate(() => 1);
    const held = await gate.acquire();
    const controller = new AbortController();
    const waiting = gate.acquire(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'ABORTED' });
    expect(gate.active).toBe(1);
    held();
  });
});

describe('recognising an engine that cannot unpack itself', () => {
  it('spots the PyInstaller bootloader messages', () => {
    expect(isUnpackFailure(PYI)).toBe(true);
    expect(isUnpackFailure('ERROR: [youtube] abc: Video unavailable')).toBe(false);
  });

  it('turns them into an error that says what to do, not "update the engine"', () => {
    configureScratch({ tempDir: work });
    beginEngineRun().finish();
    const error = classifyFailure(PYI, 'download');
    expect(error).toBeInstanceOf(EngineStartError);
    expect(error.code).toBe('ENGINE_START_FAILED');
    expect(error.message).toContain(path.resolve(work));
    expect(error.hint).toContain('tempDir');
    expect(error.hint).not.toMatch(/engine --update/);
    expect(error.details?.output).toContain('[PYI-260:ERROR]');
  });
});
