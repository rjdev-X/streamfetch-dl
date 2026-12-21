import { spawn, type ChildProcess } from 'node:child_process';
import { YtDlpNotFoundError, toAbortError } from '../errors.js';
import { ffmpegEnv, ffmpegFromYtDlpArgs } from '../ffmpeg/env.js';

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

/** Spawn yt-dlp in its own process group, without a shell. */
export function spawnYtDlp(
  binary: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv | undefined; cwd?: string | undefined; stdout?: 'pipe' | 'ignore' } = {},
): ChildProcess {
  return spawn(binary, args, {
    windowsHide: true,
    stdio: ['ignore', options.stdout ?? 'pipe', 'pipe'],
    env: withFfmpegEnv(options.env ?? ytdlpEnv(), args),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    // Own process group on POSIX so the whole tree can be signalled.
    detached: process.platform !== 'win32',
  });
}

/** Run yt-dlp without a shell. Resolves with the exit code; callers classify failures from stderr. */
export function runYtDlp(options: RunYtDlpOptions): Promise<RunYtDlpResult> {
  const { binary, args, signal, onStdoutLine, onStderrLine } = options;
  if (signal?.aborted) return Promise.reject(toAbortError(signal));

  return new Promise<RunYtDlpResult>((resolve, reject) => {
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
      else resolve({ code, stdout, stderr });
    };

    const onAbort = () => {
      killTree(child);
      finish(toAbortError(signal));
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
      finish(undefined, code);
    });
  });
}
