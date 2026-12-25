import { mkdtemp, readFile, readlink, rm, stat, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractZip } from '../../src/utils/zip.js';
import { makeZip } from '../helpers/zip.js';

const posix = process.platform !== 'win32';
let work: string;
let out: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'sf-zip-'));
  out = path.join(work, 'out');
});
afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

async function unpack(zip: Buffer) {
  const file = path.join(work, 'a.zip');
  await writeFile(file, zip);
  return extractZip(file, out);
}

describe('extractZip', () => {
  it('unpacks stored and deflated files, folders and empty files', async () => {
    const big = Buffer.alloc(700_000, 'abc');
    const result = await unpack(
      makeZip([
        { name: '_internal/' },
        { name: '_internal/lib/' },
        { name: '_internal/lib/data.bin', data: big },
        { name: '_internal/note.txt', data: 'hello', store: true },
        { name: '_internal/empty' },
        { name: 'yt-dlp', data: 'program', mode: 0o755 },
      ]),
    );
    expect(result.topLevel).toEqual(['_internal', 'yt-dlp']);
    expect(result.files).toBe(4);
    expect(await readFile(path.join(out, '_internal/lib/data.bin'))).toEqual(big);
    expect(await readFile(path.join(out, '_internal/note.txt'), 'utf8')).toBe('hello');
    expect((await stat(path.join(out, '_internal/empty'))).size).toBe(0);
    if (posix) expect((await stat(path.join(out, 'yt-dlp'))).mode & 0o111).not.toBe(0);
  });

  it.skipIf(!posix)('keeps symbolic links that stay inside the folder', async () => {
    await unpack(
      makeZip([
        { name: 'lib/real.so', data: 'x' },
        { name: 'lib/alias.so', link: 'real.so' },
      ]),
    );
    expect(await readlink(path.join(out, 'lib/alias.so'))).toBe('real.so');
  });

  it.skipIf(!posix)('refuses links that point outside the folder', async () => {
    await expect(unpack(makeZip([{ name: 'evil', link: '../../etc/passwd' }]))).rejects.toThrow(
      /unsafe link/,
    );
  });

  it('refuses paths that would leave the folder', async () => {
    await expect(unpack(makeZip([{ name: '../evil.txt', data: 'x' }]))).rejects.toThrow(/unsafe path/);
    await expect(unpack(makeZip([{ name: 'a/../../evil.txt', data: 'x' }]))).rejects.toThrow(/unsafe path/);
    await expect(unpack(makeZip([{ name: '/abs.txt', data: 'x' }]))).rejects.toThrow(/unsafe path/);
    await expect(unpack(makeZip([{ name: 'C:\\win.txt', data: 'x' }]))).rejects.toThrow(/unsafe path/);
    expect(await readdir(work)).toEqual(['a.zip', 'out']);
  });

  it('detects damaged data', async () => {
    await expect(unpack(makeZip([{ name: 'a.txt', data: 'hello world', badCrc: true }]))).rejects.toThrow(
      /damaged/,
    );
  });

  it('rejects files that are not zips, or are cut short', async () => {
    await expect(unpack(Buffer.from('this is not a zip file at all'))).rejects.toThrow(/not a zip/);
    const zip = makeZip([{ name: 'a.txt', data: Buffer.alloc(5000, 'z') }]);
    await expect(unpack(zip.subarray(0, 40))).rejects.toThrow();
  });
});
