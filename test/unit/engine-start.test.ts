import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { probeEngine, runYtDlp } from '../../src/ytdlp/run.js';
import { configureScratch, resetScratch } from '../../src/ytdlp/scratch.js';

const posix = process.platform !== 'win32';
const PYI =
  '[PYI-260:ERROR] Failed to extract curl_cffi/_wrapper.abi3.so: decompression resulted in return code -1!';

let work: string;
let counter: string;

/** A "yt-dlp" that fails to unpack itself `failures` times, then answers. It prints the TMPDIR it was given. */
async function fakeEngine(failures: number): Promise<string> {
  const script = path.join(work, 'engine');
  await writeFile(
    script,
    `#!${process.execPath}
const fs = require('node:fs');
let n = 0;
try { n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')); } catch {}
fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1));
// Like PyInstaller: unpack into $TMPDIR/_MEI..., delete it again at the end (only when it got that far).
const mei = require('node:path').join(process.env.TMPDIR, '_MEIfake');
fs.mkdirSync(mei, { recursive: true });
fs.writeFileSync(require('node:path').join(mei, 'big.so'), 'x');
if (n < ${failures}) { process.stderr.write(${JSON.stringify(PYI)} + '\\n'); process.exit(255); }
fs.rmSync(mei, { recursive: true, force: true });
console.log(process.argv.includes('--version') ? '2026.12.12' : process.env.TMPDIR);
`,
  );
  await chmod(script, 0o755);
  return script;
}

const calls = async () => Number(await readFile(counter, 'utf8'));

const savedUnpack = process.env.STREAMFETCH_ENGINE_UNPACK;

beforeEach(async () => {
  // The fake engine is a tiny script, so say that it behaves like a self-unpacking single-file build.
  process.env.STREAMFETCH_ENGINE_UNPACK = 'always';
  work = await mkdtemp(path.join(os.tmpdir(), 'sf-engine-start-'));
  counter = path.join(work, 'count');
  resetScratch();
  configureScratch({ tempDir: path.join(work, 'scratch') });
});

afterEach(async () => {
  if (savedUnpack === undefined) delete process.env.STREAMFETCH_ENGINE_UNPACK;
  else process.env.STREAMFETCH_ENGINE_UNPACK = savedUnpack;
  resetScratch();
  await rm(work, { recursive: true, force: true });
});

describe.skipIf(!posix)('starting the engine when its unpack folder is a problem', () => {
  it('gives every run its own unpack folder and removes it afterwards', async () => {
    const binary = await fakeEngine(0);
    const result = await runYtDlp({ binary, args: [] });
    expect(result.code).toBe(0);
    const used = result.stdout.trim();
    expect(path.dirname(used)).toBe(path.join(work, 'scratch'));
    expect(path.basename(used)).toMatch(/^sfdl-run-\d+-[0-9a-f]{8}$/);
    expect(existsSync(used)).toBe(false);
    expect(await readdir(path.join(work, 'scratch'))).toEqual([]);
  });

  it('removes the leftovers of a run that failed, and retries once', async () => {
    const binary = await fakeEngine(1);
    const result = await runYtDlp({ binary, args: [] });
    expect(result.code).toBe(0);
    expect(await calls()).toBe(2);
    expect(await readdir(path.join(work, 'scratch'))).toEqual([]);
  });

  it('does not retry forever: two unpack failures in a row are reported as they are', async () => {
    const binary = await fakeEngine(99);
    const result = await runYtDlp({ binary, args: [] });
    expect(result.code).toBe(255);
    expect(result.stderr).toContain('[PYI-260:ERROR]');
    expect(await calls()).toBe(2);
    expect(await readdir(path.join(work, 'scratch'))).toEqual([]);
  });

  it('does not retry an ordinary failure', async () => {
    const script = path.join(work, 'plain');
    await writeFile(
      script,
      `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(counter)}, 'x');\nprocess.stderr.write('ERROR: Video unavailable\\n');process.exit(1);\n`,
    );
    await chmod(script, 0o755);
    const result = await runYtDlp({ binary: script, args: [] });
    expect(result.code).toBe(1);
    expect(await readFile(counter, 'utf8')).toBe('x');
  });

  it('runs processes at the same time only as far as the limit allows, and frees the slot afterwards', async () => {
    const binary = await fakeEngine(0);
    const results = await Promise.all(Array.from({ length: 6 }, () => runYtDlp({ binary, args: [] })));
    expect(results.every((r) => r.code === 0)).toBe(true);
    expect(new Set(results.map((r) => r.stdout.trim())).size).toBe(6); // six different private folders
    expect(await readdir(path.join(work, 'scratch'))).toEqual([]);
  });

  it('a version probe retries once and then throws the typed error instead of looking like a broken binary', async () => {
    const ok = await fakeEngine(1);
    expect(await probeEngine(ok, ['--version'], 10_000)).toBe('2026.12.12');
    await rm(counter);
    const broken = await fakeEngine(99);
    await expect(probeEngine(broken, ['--version'], 10_000)).rejects.toMatchObject({
      code: 'ENGINE_START_FAILED',
    });
  });

  it('a probe of a program that simply fails still answers "does not run" (undefined)', async () => {
    const script = path.join(work, 'plain2');
    await writeFile(script, `#!${process.execPath}\nprocess.exit(3);\n`);
    await chmod(script, 0o755);
    expect(await probeEngine(script, ['--version'], 10_000)).toBeUndefined();
  });
});
