import { createWriteStream } from 'node:fs';
import { chmod, mkdir, open, symlink, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';

/**
 * A small, dependency-free ZIP reader, enough for the release archives we download (yt-dlp's one-directory builds):
 * stored and deflated entries, Unix permissions, symlinks, CRC check, no path escapes. ZIP64 and encryption are not
 * supported (the caller gets an error and falls back to something else).
 */

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const S_IFDIR = 0o040000;

interface Entry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
  mode: number | undefined;
  isDirectory: boolean;
}

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await file.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) throw new Error('unexpected end of the zip file');
    done += bytesRead;
  }
  return buffer;
}

async function listEntries(file: FileHandle): Promise<Entry[]> {
  const { size } = await file.stat();
  const tailLength = Math.min(size, 22 + 0xffff);
  const tail = await readAt(file, size - tailLength, tailLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = tail.readUInt16LE(eocd + 10);
  const directorySize = tail.readUInt32LE(eocd + 12);
  const directoryOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff)
    throw new Error('zip64 archives are not supported');

  const directory = await readAt(file, directoryOffset, directorySize);
  const entries: Entry[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (directory.readUInt32LE(at) !== CENTRAL) throw new Error('damaged zip directory');
    const madeBy = directory.readUInt16LE(at + 4);
    const flags = directory.readUInt16LE(at + 8);
    const nameLength = directory.readUInt16LE(at + 28);
    const extraLength = directory.readUInt16LE(at + 30);
    const commentLength = directory.readUInt16LE(at + 32);
    const attributes = directory.readUInt32LE(at + 38);
    const name = directory.toString(flags & 0x800 ? 'utf8' : 'latin1', at + 46, at + 46 + nameLength);
    if (flags & 1) throw new Error('encrypted zip entries are not supported');
    const unix = madeBy >> 8 === 3;
    const mode = unix ? attributes >>> 16 : undefined;
    entries.push({
      name,
      method: directory.readUInt16LE(at + 10),
      crc: directory.readUInt32LE(at + 16),
      compressedSize: directory.readUInt32LE(at + 20),
      size: directory.readUInt32LE(at + 24),
      offset: directory.readUInt32LE(at + 42),
      mode,
      isDirectory: name.endsWith('/') || (mode !== undefined && (mode & S_IFMT) === S_IFDIR),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep);
}

/** Where the entry goes, or throws when it would land outside `root`. */
function destinationOf(root: string, name: string): string {
  const clean = name.replace(/\\/g, '/');
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').includes('..'))
    throw new Error(`unsafe path in the zip: ${name}`);
  const target = path.resolve(root, clean);
  if (!inside(root, target)) throw new Error(`unsafe path in the zip: ${name}`);
  return target;
}

class Crc extends Transform {
  value = 0;
  size = 0;
  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: () => void): void {
    this.value = crc32(chunk, this.value);
    this.size += chunk.length;
    this.push(chunk);
    callback();
  }
}

/** The raw bytes of an entry, read in pieces so a big file never sits in memory. */
async function* pieces(file: FileHandle, start: number, length: number): AsyncGenerator<Buffer> {
  let position = start;
  let left = length;
  while (left > 0) {
    const size = Math.min(left, 256 * 1024);
    const buffer = Buffer.allocUnsafe(size);
    const { bytesRead } = await file.read(buffer, 0, size, position);
    if (bytesRead === 0) throw new Error('unexpected end of the zip file');
    yield buffer.subarray(0, bytesRead);
    position += bytesRead;
    left -= bytesRead;
  }
}

async function dataStart(file: FileHandle, entry: Entry): Promise<number> {
  const header = await readAt(file, entry.offset, 30);
  if (header.readUInt32LE(0) !== LOCAL) throw new Error(`damaged zip entry: ${entry.name}`);
  return entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
}

async function readWhole(file: FileHandle, entry: Entry): Promise<Buffer> {
  const start = await dataStart(file, entry);
  const raw = entry.compressedSize ? await readAt(file, start, entry.compressedSize) : Buffer.alloc(0);
  if (entry.method === 0) return raw;
  return inflateRawSync(raw);
}

export interface ExtractedZip {
  /** Number of files written. */
  files: number;
  /** Names directly inside the target folder. */
  topLevel: string[];
}

/** Unpack `zipFile` into `destination` (created when needed). Throws on anything unexpected; leaves partial output. */
export async function extractZip(zipFile: string, destination: string): Promise<ExtractedZip> {
  const root = path.resolve(destination);
  await mkdir(root, { recursive: true });
  const file = await open(zipFile, 'r');
  try {
    const entries = await listEntries(file);
    const top = new Set<string>();
    let files = 0;
    for (const entry of entries) {
      const target = destinationOf(root, entry.name);
      const first = path.relative(root, target).split(path.sep)[0];
      if (first) top.add(first);
      if (entry.isDirectory) {
        await mkdir(target, { recursive: true });
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      if (entry.mode !== undefined && (entry.mode & S_IFMT) === S_IFLNK) {
        const linkTarget = (await readWhole(file, entry)).toString('utf8');
        if (!inside(root, path.resolve(path.dirname(target), linkTarget)))
          throw new Error(`unsafe link in the zip: ${entry.name}`);
        await symlink(linkTarget, target);
        continue;
      }
      if (entry.method !== 0 && entry.method !== 8) throw new Error(`unsupported zip method ${entry.method}`);
      if (entry.compressedSize === 0 && entry.size === 0) {
        await writeFile(target, '');
      } else {
        const start = await dataStart(file, entry);
        const crc = new Crc();
        const streams: Array<NodeJS.ReadableStream | NodeJS.WritableStream | NodeJS.ReadWriteStream> = [
          Readable.from(pieces(file, start, entry.compressedSize)),
        ];
        if (entry.method === 8) streams.push(createInflateRaw());
        streams.push(crc, createWriteStream(target));
        await pipeline(streams);
        if (crc.size !== entry.size || crc.value !== entry.crc)
          throw new Error(`damaged zip entry: ${entry.name}`);
      }
      if (entry.mode !== undefined) await chmod(target, (entry.mode & 0o777) | 0o600);
      files++;
    }
    return { files, topLevel: [...top].sort() };
  } finally {
    await file.close();
  }
}
