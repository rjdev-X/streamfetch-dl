import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ffmpegEnv, ffmpegFromYtDlpArgs, isStaticElf } from '../../src/ffmpeg/env.js';

/** A minimal ELF file: a header followed by program headers of the given types (1 = PT_LOAD, 3 = PT_INTERP). */
function elf(options: { bits: 32 | 64; little: boolean; types: number[] }): Buffer {
  const { bits, little, types } = options;
  const headerSize = bits === 64 ? 64 : 52;
  const entrySize = bits === 64 ? 56 : 32;
  const buf = Buffer.alloc(headerSize + entrySize * types.length);
  buf.writeUInt32BE(0x7f454c46, 0);
  buf[4] = bits === 64 ? 2 : 1;
  buf[5] = little ? 1 : 2;
  buf[6] = 1;
  const u16 = (value: number, at: number) =>
    little ? buf.writeUInt16LE(value, at) : buf.writeUInt16BE(value, at);
  const u32 = (value: number, at: number) =>
    little ? buf.writeUInt32LE(value, at) : buf.writeUInt32BE(value, at);
  if (bits === 64) {
    if (little) buf.writeBigUInt64LE(BigInt(headerSize), 32);
    else buf.writeBigUInt64BE(BigInt(headerSize), 32);
    u16(entrySize, 54);
    u16(types.length, 56);
  } else {
    u32(headerSize, 28);
    u16(entrySize, 42);
    u16(types.length, 44);
  }
  types.forEach((type, i) => u32(type, headerSize + i * entrySize));
  return buf;
}

describe('isStaticElf', () => {
  let dir: string;
  const files: Record<string, Buffer> = {};

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-dl-elf-'));
    files['static64'] = elf({ bits: 64, little: true, types: [1, 1] });
    files['dynamic64'] = elf({ bits: 64, little: true, types: [1, 3, 1] });
    files['static32'] = elf({ bits: 32, little: true, types: [1] });
    files['dynamic32'] = elf({ bits: 32, little: true, types: [3, 1] });
    files['staticBigEndian'] = elf({ bits: 64, little: false, types: [1] });
    files['dynamicBigEndian'] = elf({ bits: 64, little: false, types: [3] });
    files['script'] = Buffer.from('#!/bin/sh\necho hi\n');
    files['empty'] = Buffer.alloc(0);
    for (const [name, data] of Object.entries(files)) await writeFile(path.join(dir, name), data);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['static64', true],
    ['dynamic64', false],
    ['static32', true],
    ['dynamic32', false],
    ['staticBigEndian', true],
    ['dynamicBigEndian', false],
    ['script', false],
    ['empty', false],
    ['missing', false],
  ])('%s -> %s', (name, expected) => {
    expect(isStaticElf(path.join(dir, name))).toBe(expected);
  });

  describe.skipIf(process.platform !== 'linux')('ffmpegEnv (Linux)', () => {
    it('points GCONV_PATH away from the host for a static ffmpeg, leaving the original env alone', () => {
      const original = { PATH: '/bin' };
      const env = ffmpegEnv(path.join(dir, 'static64'), original);
      expect(env.GCONV_PATH).toMatch(/nonexistent/);
      expect(env.PATH).toBe('/bin');
      expect(original).toEqual({ PATH: '/bin' });
    });

    it('does not touch a dynamically linked ffmpeg', () => {
      const original = { PATH: '/bin' };
      expect(ffmpegEnv(path.join(dir, 'dynamic64'), original)).toBe(original);
    });

    it('respects a GCONV_PATH the user already set', () => {
      const original = { GCONV_PATH: '/my/gconv' };
      expect(ffmpegEnv(path.join(dir, 'static64'), original)).toBe(original);
    });
  });
});

describe('ffmpegFromYtDlpArgs', () => {
  it('reads the ffmpeg path from yt-dlp arguments', () => {
    expect(ffmpegFromYtDlpArgs(['-J', '--ffmpeg-location', '/opt/ffmpeg', 'https://x'])).toBe('/opt/ffmpeg');
  });

  it('returns nothing when there is none, or it has no value', () => {
    expect(ffmpegFromYtDlpArgs(['-J', 'https://x'])).toBeUndefined();
    expect(ffmpegFromYtDlpArgs(['--ffmpeg-location'])).toBeUndefined();
    expect(ffmpegFromYtDlpArgs(['--ffmpeg-location', '--no-warnings'])).toBeUndefined();
  });
});
