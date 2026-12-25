import { spawn, type ChildProcess } from 'node:child_process';
import { YtDlpNotFoundError, toAbortError } from '../errors.js';
import { ffmpegEnv, ffmpegFromYtDlpArgs } from '../ffmpeg/env.js';
import { classifyFailure } from './failures.js';
import {
  beginEngineRun,
  engineGate,
  needsUnpack,
  isUnpackFailure,
  reportUnpackFailure,
  type EngineRun,
} from './scratch.js';

export interface RunYtDlpOptions {
  binary: string;
  args: string[];
  signal?: AbortSignal | undefined;
  /** Called per stdout line (stdout is then not buffered). */
  onStdoutLine?: ((line: string) => void) | undefined;
  onStderrLine?: ((line: string) => void) | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  cwd?: string | undefined;
}

export interface RunYtDlpResult {
  code: number | null;
  /** Empty when `onStdoutLine` is given. */
  stdout: string;
  /** Last ~64 KiB of stderr. */
  stderr: string;
}

const STDERR_LIMIT = 64 * 1024;
const KILL_GRACE_MS = 4_000;

/** Clean environment for a deterministic, UTF-8, colourless run. */
export function ytdlpEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  // The standalone build unpacks itself into the temp dir on every start. Hosts that mount /tmp noexec
  // (some panels, hardened containers) need STREAMFETCH_TMPDIR pointed at a writable, executable folder.
  const tmp = process.env.STREAMFETCH_TMPDIR?.trim();
  return {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    NO_COLOR: '1',
    ...(tmp ? { TMPDIR: tmp, TEMP: tmp, TMP: tmp } : {}),
    ...extra,
  };
}

/** Stop yt-dlp and everything it started (PyInstaller builds run the real program as a child). */
export function killTree(child: ChildProcess, grace = KILL_GRACE_MS): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.on('error', () => child.kill('SIGKILL'));
    return;
  }
  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // Already gone.
      }
    }
  };
  signalGroup('SIGTERM');
  const timer = setTimeout(() => signalGroup('SIGKILL'), grace);
  timer.unref();
  child.once('close', () => clearTimeout(timer));
}

function lineSplitter(onLine: (line: string) => void): { push(chunk: string): void; flush(): void } {
  let buffer = '';
  return {
    push(chunk) {
      buffer += chunk;
      let index: number;
      while ((index = buffer.search(/\r?\n|\r/)) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + (buffer[index] === '\r' && buffer[index + 1] === '\n' ? 2 : 1));
        if (line) onLine(line);
      }
    },
    flush() {
      if (buffer) onLine(buffer);
      buffer = '';
    },
  };
}

/** yt-dlp starts ffmpeg itself, so a static ffmpeg's environment fix has to be on yt-dlp's process. */
function withFfmpegEnv(env: NodeJS.ProcessEnv, args: readonly string[]): NodeJS.ProcessEnv {
  const ffmpeg = ffmpegFromYtDlpArgs(args);
  return ffmpeg ? ffmpegEnv(ffmpeg, env) : env;
}

const engineRuns = new WeakMap<ChildProcess, EngineRun>();

/** The private unpack folder of a process started by `spawnYtDlp`. */
export function engineRunOf(child: ChildProcess): EngineRun | undefined {
  return engineRuns.get(child);
}

/**
 * Spawn yt-dlp in its own process group, without a shell. The process gets a private unpack folder (see scratch.ts)
 * that is deleted when it ends. Callers that start many processes should hold a slot of `engineGate` meanwhile.
 */
export function spawnYtDlp(
  binary: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv | undefined; cwd?: string | undefined; stdout?: 'pipe' | 'ignore' } = {},
): ChildProcess {
  // Only a program that unpacks itself needs a private unpack folder.
  const run = needsUnpack(binary) ? beginEngineRun() : undefined;
  let child: ChildProcess;
  try {
    child = spawn(binary, args, {
      windowsHide: true,
      stdio: ['ignore', options.stdout ?? 'pipe', 'pipe'],
      env: { ...withFfmpegEnv(options.env ?? ytdlpEnv(), args), ...run?.env },
      ...(options.cwd ? { cwd: options.cwd } : {}),
      // Own process group on POSIX so the whole tree can be signalled.
      detached: process.platform !== 'win32',
    });
  } catch (error) {
    void run?.finish();
    throw error;
  }
  if (run) {
    engineRuns.set(child, run);
    child.once('close', () => void run.finish());
    child.once('error', () => void run.finish());
  }
  return child;
}

/** Run yt-dlp without a shell. Resolves with the exit code; callers classify failures from stderr. */
export async function runYtDlp(options: RunYtDlpOptions): Promise<RunYtDlpResult> {
  const first = await runOnce(options);
  if (first.result.code === 0 || !isUnpackFailure(first.result.stderr) || options.signal?.aborted)
    return first.result;
  // The program could not unpack itself (full temp folder). Clean up, avoid that folder, and try once more.
  if (first.root) reportUnpackFailure(first.root);
  return (await runOnce(options)).result;
}

async function runOnce(
  options: RunYtDlpOptions,
): Promise<{ result: RunYtDlpResult; root: string | undefined }> {
  if (options.signal?.aborted) throw toAbortError(options.signal);
  const release = needsUnpack(options.binary) ? await engineGate.acquire(options.signal) : () => undefined;
  try {
    return await spawnAndWait(options);
  } finally {
    release();
  }
}

function spawnAndWait(
  options: RunYtDlpOptions,
): Promise<{ result: RunYtDlpResult; root: string | undefined }> {
  const { binary, args, signal, onStdoutLine, onStderrLine } = options;
  if (signal?.aborted) return Promise.reject(toAbortError(signal));

  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnYtDlp(binary, args, { env: options.env, cwd: options.cwd });
    } catch (cause) {
      reject(new YtDlpNotFoundError(`Cannot start yt-dlp: ${(cause as Error).message}`, { cause }));
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    const outLines = onStdoutLine ? lineSplitter(onStdoutLine) : undefined;
    const errLines = lineSplitter((line) => onStderrLine?.(line));

    const finish = (error?: unknown, code: number | null = null) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve({ result: { code, stdout, stderr }, root: engineRunOf(child)?.root });
    };

    let abortError: Error | undefined;
    const onAbort = () => {
      abortError = toAbortError(signal);
      killTree(child);
      // Report the abort once the process is gone and its unpack folder is deleted, but never wait long for that.
      setTimeout(() => finish(abortError), 5_000).unref();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (outLines) outLines.push(chunk);
      else stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_LIMIT);
      errLines.push(chunk);
    });
    child.on('error', (cause) => {
      const code = (cause as NodeJS.ErrnoException).code;
      finish(
        code === 'ENOENT' || code === 'EACCES'
          ? new YtDlpNotFoundError(`Cannot run yt-dlp at ${binary}: ${cause.message}`, { cause })
          : cause,
      );
    });
    child.on('close', (code) => {
      outLines?.flush();
      errLines.flush();
      // Wait until the unpack folder is gone, so a retry (or the next process) sees the space again.
      const cleanup = engineRunOf(child)?.finish() ?? Promise.resolve();
      void cleanup.then(() => (abortError ? finish(abortError) : finish(undefined, code)));
    });
  });
}

interface ProbeAttempt {
  version: string | undefined;
  stderr: string;
  root: string | undefined;
}

function probeAttempt(
  binary: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ProbeAttempt> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess;
    let stderr = '';
    let out = '';
    const done = (version: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ version, stderr, root: child ? engineRunOf(child)?.root : undefined });
    };
    const stop = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      done(undefined);
    };
    const onAbort = () => stop();
    const timer = setTimeout(stop, timeoutMs);
    try {
      child = spawnYtDlp(binary, args);
    } catch {
      done(undefined);
      return;
    }
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-4096)));
    child.on('error', () => done(undefined));
    child.on('close', (code) => {
      const cleanup = engineRunOf(child)?.finish() ?? Promise.resolve();
      void cleanup.then(() =>
        done(code === 0 && out.trim() ? (out.trim().split(/\r?\n/)[0] ?? undefined) : undefined),
      );
    });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run `<binary> <args>` (a `--version` style call) and return its first output line; undefined when the program does
 * not run. When it cannot even unpack itself (full temp folder) the call is repeated once somewhere else, and a second
 * failure of that kind throws the typed error instead of looking like a broken download.
 */
export async function probeEngine(
  binary: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const first = await probeAttempt(binary, args, timeoutMs, signal);
  if (first.version || !isUnpackFailure(first.stderr)) return first.version;
  if (first.root) reportUnpackFailure(first.root);
  const second = await probeAttempt(binary, args, timeoutMs, signal);
  if (second.version) return second.version;
  if (isUnpackFailure(second.stderr)) throw classifyFailure(second.stderr, 'extract');
  return undefined;
}
