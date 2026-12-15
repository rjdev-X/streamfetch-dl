// Check packed ESM, CJS, TypeScript, and CLI consumers in a temporary project.

import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const run = (command, cwd) =>
  execSync(command, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

const packed = JSON.parse(run('npm pack --json --silent', root));
const tarball = path.join(root, packed[0].filename);
console.log(
  `packed ${packed[0].filename} (${packed[0].entryCount} files, ${(packed[0].size / 1024).toFixed(0)} KB)`,
);
const unexpected = packed[0].files
  .map((f) => f.path)
  // Reject unexpected package contents, including source maps.
  .filter(
    (p) => !/^(dist\/[^/]+\.(js|cjs|d\.ts|d\.cts)|README\.md|LICENSE|CHANGELOG\.md|package\.json)$/.test(p),
  );
if (unexpected.length) throw new Error(`unexpected files in tarball: ${unexpected.join(', ')}`);

const dir = mkdtempSync(path.join(os.tmpdir(), 'streamfetch-dl-smoke-'));
try {
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'smoke', private: true }, null, 2));
  run(`npm install --no-audit --no-fund --loglevel=error "${tarball}" typescript@6 @types/node@22`, dir);

  writeFileSync(
    path.join(dir, 'esm.mjs'),
    `import { StreamFetch, normalizeInput, NoSuitableFormatError, isStreamFetchError } from 'streamfetch-dl';
const yt = new StreamFetch({ cacheDir: false });
if (normalizeInput('dQw4w9WgXcQ') !== 'https://www.youtube.com/watch?v=dQw4w9WgXcQ') throw new Error('normalizeInput');
if (!isStreamFetchError(new NoSuitableFormatError('x'))) throw new Error('errors');
if (new NoSuitableFormatError('x').name !== 'NoSuitableFormatError') throw new Error('error name');
const ff = await yt.resolveFfmpeg();
console.log('esm ok, ffmpeg from', ff.source);

const { createHandler, createServer } = await import('streamfetch-dl/server');
if (typeof createHandler !== 'function' || typeof createServer !== 'function') throw new Error('server exports');
const server = createServer({ port: 0, host: '127.0.0.1', client: yt });
await new Promise((resolve) => server.once('listening', resolve));
const help = await (await fetch('http://127.0.0.1:' + server.address().port + '/')).json();
if (help.success !== true || !help.actions?.info) throw new Error('server help');
const refused = await fetch('http://127.0.0.1:' + server.address().port + '/?action=info&url=http://127.0.0.1/x');
if (refused.status !== 400) throw new Error('private address must be refused, got ' + refused.status);
await new Promise((resolve) => server.close(resolve));
console.log('esm server ok');
`,
  );
  writeFileSync(
    path.join(dir, 'cjs.cjs'),
    `const { StreamFetch, normalizeInput, selectFormats } = require('streamfetch-dl');
(async () => {
  const yt = new StreamFetch({ cacheDir: false });
  if (typeof yt.download !== 'function' || typeof selectFormats !== 'function') throw new Error('exports');
  if (!normalizeInput('dQw4w9WgXcQ').includes('watch?v=')) throw new Error('normalizeInput');
  // Installs (and verifies the checksum of) the standalone yt-dlp for this platform, then runs it.
  const engine = await yt.getEngine();
  console.log('cjs ok, yt-dlp', engine.version, '(' + engine.source + ')');
  const { createHandler } = require('streamfetch-dl/server');
  if (typeof createHandler !== 'function') throw new Error('server require');
  console.log('cjs server ok');
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );
  writeFileSync(
    path.join(dir, 'consumer.ts'),
    `import { StreamFetch, type DownloadOptions, type VideoInfo, type ProgressEvent } from 'streamfetch-dl';
import { createHandler, type HandlerOptions } from 'streamfetch-dl/server';
const handlerOptions: HandlerOptions = { apiKey: 'x', allowedHosts: ['youtube.com'], cors: false };
export const handler = createHandler(handlerOptions);
const options: DownloadOptions = { type: 'audio', audioFormat: 'mp3', quality: '1080p60' };
export async function demo(url: string): Promise<VideoInfo> {
  const yt = new StreamFetch();
  yt.on('progress', (p: ProgressEvent) => p.percent.toFixed(1));
  await yt.download(url, options);
  return yt.getInfo(url);
}
`,
  );
  for (const [moduleKind, resolution] of [
    ['node16', 'node16'],
    ['esnext', 'bundler'],
  ]) {
    writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          module: moduleKind,
          moduleResolution: resolution,
          target: 'es2022',
          types: ['node'],
        },
        files: ['consumer.ts'],
      }),
    );
    run('npx tsc -p tsconfig.json', dir);
    console.log(`ts ok (moduleResolution ${resolution})`);
  }

  process.stdout.write(run('node esm.mjs', dir));
  process.stdout.write(run('node cjs.cjs', dir));
  const version = run('npx streamfetch-dl --version', dir).trim();
  console.log('bin ok:', version);
  const help = run('npx streamfetch-dl --help', dir);
  for (const word of ['images', 'gif', 'links', 'tree', 'init', 'engine']) {
    if (!help.includes(word)) throw new Error(`--help does not mention "${word}"`);
  }
  run('npx streamfetch-dl init', dir);
  for (const file of ['streamfetch-example.mjs', 'streamfetch-server.mjs']) {
    if (!existsSync(path.join(dir, file))) throw new Error(`init did not write ${file}`);
  }
  console.log('init ok');
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(tarball, { force: true });
}
