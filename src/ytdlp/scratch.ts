import { existsSync, mkdirSync, readdirSync, rmSync, statSync, statfsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { toAbortError } from '../errors.js';
import { defaultCacheDir } from '../utils/fs.js';

/**
 * The single-file yt-dlp / gallery-dl builds are PyInstaller "one-file" programs: every start they unpack themselves
 * (about 90 MB today) into the temp folder and delete that again when they exit. On game and bot panels the temp folder
 * is often a 100 MB RAM disk, so two copies running at once do not fit; the failed copies leave half-unpacked folders
 * behind, and from then on every start fails with `[PYI-...] Failed to extract ...: decompression resulted in return
 * code -1`.
 *
 * The one-directory yt-dlp build that streamfetch-dl installs by default does not unpack anything, so none of this
 * applies to it: it starts in the normal way and any number of copies run at once. For the programs that do unpack
 * themselves (gallery-dl, a single-file yt-dlp you pointed us at) this module keeps the failure from happening:
 *
 * - every run gets its own unpack folder, which is deleted when the run ends (even when it was killed or crashed),
 * - the folder is made in the OS temp dir only when it has room, otherwise on the disk next to the engine cache,
 * - the runs wait for each other only when the free space would not fit one more copy,
 * - leftovers of earlier crashed processes are removed once per process.
 */

/** What one running copy needs (about 90 MB unpacked today, with margin for bigger builds). */
export const ENGINE_RUN_BYTES = 150 * 1024 * 1024;
/** A program smaller than this cannot be a self-unpacking build (those are 40 MB and up). */
const SELF_UNPACKING_MIN_BYTES = 20 * 1024 * 1024;
/** A folder that produced an unpack failure is avoided for this long. */
const BAD_ROOT_MS = 30 * 60_000;
const STALE_MS = 24 * 3_600_000;
const RUN_DIR = /^sfdl-run-(\d+)-[0-9a-f]+$/;

interface ScratchConfig {
  tempDir?: string | undefined;
  cacheDir?: string | undefined;
}

let config: ScratchConfig = {};
const badRoots = new Map<string, number>();
const activeDirs = new Set<string>();
const sweptRoots = new Set<string>();
let lastRoot: { dir: string; freeBytes: number | undefined } | undefined;

/** Remember the instance's `tempDir` / `cacheDir`. Only values that are set replace earlier ones. */
export function configureScratch(next: ScratchConfig): void {
  config = {
    tempDir: next.tempDir ?? config.tempDir,
    cacheDir: next.cacheDir ?? config.cacheDir,
  };
}

/** Free bytes on the disk holding `dir` (or its nearest existing parent); undefined when it cannot be told. */
export function freeBytes(dir: string): number | undefined {
  let current = path.resolve(dir);
  for (let i = 0; i < 64; i++) {
    try {
      const stats = statfsSync(current);
      return Number(stats.bavail) * Number(stats.bsize);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }
  return undefined;
}

function explicitRoot(): string | undefined {
  return config.tempDir?.trim() || process.env.STREAMFETCH_TMPDIR?.trim() || undefined;
}

/** The folder on the engine's disk that is used when the OS temp dir is too small. */
export function fallbackRoot(): string {
  return path.join(config.cacheDir?.trim() || defaultCacheDir(), 'tmp');
}

/**
 * Where temporary files that need `needBytes` of room should go: the folder the user chose, else the OS temp dir
 * when it has room, else a folder next to the engine cache. Never throws.
 */
export function scratchRoot(needBytes: number = 2 * ENGINE_RUN_BYTES): {
  dir: string;
  freeBytes: number | undefined;
} {
  const chosen = explicitRoot();
  if (chosen) return { dir: path.resolve(chosen), freeBytes: freeBytes(chosen) };
  const osDir = os.tmpdir();
  const osFree = freeBytes(osDir);
  const osBadUntil = badRoots.get(osDir) ?? 0;
  if (osBadUntil < Date.now() && (osFree === undefined || osFree >= needBytes))
    return { dir: osDir, freeBytes: osFree };
  const fallback = fallbackRoot();
  return { dir: fallback, freeBytes: freeBytes(fallback) };
}

/** A new private folder for temporary files that may get big, somewhere with room (see `scratchRoot`). */
export async function makeScratchDir(prefix: string, needBytes = 1024 * 1024 * 1024): Promise<string> {
  const { dir } = scratchRoot(needBytes);
  await mkdir(dir, { recursive: true });
  return mkdtemp(path.join(dir, prefix));
}

/** An engine run failed to unpack in `dir`: avoid it for a while and clean what that run left behind. */
export function reportUnpackFailure(dir: string): void {
  badRoots.set(dir, Date.now() + BAD_ROOT_MS);
  sweptRoots.delete(dir);
  sweepStale(dir);
}

/** Forget everything learned so far (for tests). */
export function resetScratch(): void {
  config = {};
  badRoots.clear();
  sweptRoots.clear();
  lastRoot = undefined;
}

/** What the last engine run used, for error messages. */
export function lastScratch(): { dir: string; freeBytes: number | undefined } | undefined {
  return lastRoot ? { ...lastRoot, freeBytes: freeBytes(lastRoot.dir) } : undefined;
}

/** Remove unpack folders left by crashed processes (their owner is gone, or they are older than a day). */
export function sweepStale(root: string): void {
  if (sweptRoots.has(root)) return;
  sweptRoots.add(root);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  const privateRoot = path.resolve(root) === path.resolve(fallbackRoot());
  for (const name of names) {
    const match = RUN_DIR.exec(name);
    const full = path.join(root, name);
    // Half-finished downloads of a crashed process pile up in our own folder (a RAM disk would have been wiped).
    if (!match && privateRoot && name.startsWith('streamfetch-dl-')) {
      try {
        if (Date.now() - statSync(full).mtimeMs > STALE_MS) rmSync(full, { recursive: true, force: true });
      } catch {
        // Gone already.
      }
      continue;
    }
    if (!match || activeDirs.has(full)) continue;
    const pid = Number(match[1]);
    let age: number;
    try {
      age = Date.now() - statSync(full).mtimeMs;
    } catch {
      continue; // Gone already.
    }
    let abandoned: boolean;
    if (pid === process.pid) {
      // Not one of ours (it is not in `activeDirs`): a leftover of an earlier process that had this pid (containers
      // restart with the same pid), or of another copy of this library in the same process. Give the latter time.
      abandoned = age > 10 * 60_000;
    } else {
      try {
        process.kill(pid, 0);
        abandoned = false; // The owner is still running.
      } catch (error) {
        abandoned = (error as NodeJS.ErrnoException).code !== 'EPERM';
      }
    }
    if (abandoned || age > STALE_MS) rmSync(full, { recursive: true, force: true });
  }
}

export interface EngineRun {
  /** Environment variables that point the engine's unpack folder at this run's own folder. */
  env: Record<string, string>;
  /** The folder the run unpacks into (its parent is the root). */
  root: string;
  /** Delete the run's folder. Safe to call more than once; resolves when it is gone. */
  finish(): Promise<void>;
}

/** Make a private unpack folder for one engine process. Returns no env when no folder could be made. */
export function beginEngineRun(): EngineRun {
  const { dir: root, freeBytes: free } = scratchRoot();
  lastRoot = { dir: root, freeBytes: free };
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  } catch {
    // The engine will use whatever its environment says.
  }
  sweepStale(root);
  const dir = path.join(root, `sfdl-run-${process.pid}-${randomBytes(4).toString('hex')}`);
  activeDirs.add(dir);
  let made = true;
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    made = false;
    activeDirs.delete(dir);
  }
  let done: Promise<void> | undefined;
  return {
    env: made ? { TMPDIR: dir, TEMP: dir, TMP: dir } : {},
    root,
    finish() {
      done ??= made
        ? rm(dir, { recursive: true, force: true })
            .catch(() => undefined)
            .finally(() => activeDirs.delete(dir))
        : Promise.resolve();
      return done;
    },
  };
}

/** `always` / `never` overrides the guess made by `needsUnpack` (for unusual builds, and for tests). */
export const ENGINE_UNPACK_ENV = 'STREAMFETCH_ENGINE_UNPACK';

/**
 * Whether `binary` unpacks itself into the temp folder on every start: a large single-file build. The one-directory
 * build (it has an `_internal` folder next to it), Python scripts and zipapps do not. Unknown means yes.
 */
export function needsUnpack(binary: string): boolean {
  const forced = process.env[ENGINE_UNPACK_ENV]?.trim().toLowerCase();
  if (forced === 'always') return true;
  if (forced === 'never') return false;
  try {
    if (statSync(binary).size < SELF_UNPACKING_MIN_BYTES) return false;
    return !existsSync(path.join(path.dirname(binary), '_internal'));
  } catch {
    return true;
  }
}

/**
 * How many self-unpacking processes fit at once: the free space in the unpack folder over what one copy needs.
 * Enough room (the normal case) means no limit at all.
 */
export function engineCapacity(): number {
  const free = scratchRoot().freeBytes;
  if (free === undefined) return Infinity;
  return Math.max(1, Math.floor(free / ENGINE_RUN_BYTES));
}

/** Makes self-unpacking engine processes wait for each other when the unpack folder is too small for all of them. */
export class EngineGate {
  #active = 0;
  readonly #waiting = new Set<() => void>();
  readonly #capacity: () => number;

  constructor(capacity: () => number = engineCapacity) {
    this.#capacity = capacity;
  }

  get active(): number {
    return this.#active;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    while (this.#active >= this.#capacity()) {
      if (signal?.aborted) throw toAbortError(signal);
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.#waiting.delete(wake);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        this.#waiting.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
    if (signal?.aborted) throw toAbortError(signal);
    this.#active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active--;
      for (const wake of [...this.#waiting]) wake();
    };
  }
}

export const engineGate = new EngineGate();

/** True when the output is a PyInstaller bootloader failure: the program could not even unpack itself. */
export function isUnpackFailure(stderr: string): boolean {
  return /\[PYI-\d+(?::[A-Z]+)?\]/.test(stderr);
}
