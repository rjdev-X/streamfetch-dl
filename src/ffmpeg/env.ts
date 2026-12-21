import { closeSync, openSync, readSync } from 'node:fs';

/**
 * Static glibc builds of ffmpeg (the one ffmpeg-static ships for Linux) call iconv for some text, for example the
 * service names inside MPEG-TS, which is what every HLS download is made of. iconv then loads the gconv modules of
 * the *host's* glibc into a different, statically linked glibc, and ffmpeg dies with a segmentation fault. It happens
 * on current Ubuntu and Debian, including GitHub's runners and most Docker images, and shows up as yt-dlp saying
 * "Postprocessing: libpostproc 58. 1.100".
 *
 * Pointing GCONV_PATH at a folder that does not exist makes iconv fail cleanly (ffmpeg then keeps the raw text),
 * and ffmpeg carries on. Only static builds get this; a normal dynamically linked ffmpeg is left alone.
 */
const NO_GCONV = '/nonexistent/streamfetch-dl-gconv';

const PT_INTERP = 3;
const staticCache = new Map<string, boolean>();

/**
 * True when an ELF executable has no dynamic loader (no PT_INTERP header), i.e. it is linked statically.
 * Returns false for anything that is not a readable ELF file.
 */
export function isStaticElf(file: string): boolean {
  const cached = staticCache.get(file);
  if (cached !== undefined) return cached;
  let result = false;
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const head = Buffer.alloc(64);
    if (readSync(fd, head, 0, 64, 0) === 64 && head.readUInt32BE(0) === 0x7f454c46) {
      const is64 = head[4] === 2;
      const little = head[5] === 1;
      const u16 = (buf: Buffer, at: number) => (little ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
      const u32 = (buf: Buffer, at: number) => (little ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
      const u64 = (buf: Buffer, at: number) =>
        Number(little ? buf.readBigUInt64LE(at) : buf.readBigUInt64BE(at));
      const offset = is64 ? u64(head, 32) : u32(head, 28);
      const entrySize = is64 ? u16(head, 54) : u16(head, 42);
      const count = is64 ? u16(head, 56) : u16(head, 44);
      if (entrySize >= 4 && count > 0 && count < 512) {
        const table = Buffer.alloc(entrySize * count);
        readSync(fd, table, 0, table.length, offset);
        result = true;
        for (let i = 0; i < count; i++) {
          if (u32(table, i * entrySize) === PT_INTERP) {
            result = false;
            break;
          }
        }
      }
    }
  } catch {
    result = false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Nothing to do.
      }
    }
  }
  staticCache.set(file, result);
  return result;
}

/**
 * Environment for running `binary` (an ffmpeg). Unchanged unless it is a statically linked build on Linux and the
 * caller has not set GCONV_PATH themselves.
 */
export function ffmpegEnv(binary: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (process.platform !== 'linux' || env.GCONV_PATH !== undefined) return env;
  return isStaticElf(binary) ? { ...env, GCONV_PATH: NO_GCONV } : env;
}

/** The ffmpeg that `--ffmpeg-location` names in yt-dlp's arguments, when it is a file. */
export function ffmpegFromYtDlpArgs(args: readonly string[]): string | undefined {
  const index = args.lastIndexOf('--ffmpeg-location');
  const value = index === -1 ? undefined : args[index + 1];
  return value && !value.startsWith('-') ? value : undefined;
}
