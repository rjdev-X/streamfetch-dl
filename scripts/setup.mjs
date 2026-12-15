#!/usr/bin/env node
// One-stop setup used by `npm install` (prepare), `npm start` and `npm run setup`.
//   1. makes sure the cookies/ folder exists
//   2. bundles new or changed cookie files (encrypted) into the package
//   3. builds dist/ when it is missing or older than the sources
//   4. installs the yt-dlp engine (best effort)
// It never fails an `npm install`: problems are printed and `npm start` will show the details.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const quiet = args.has('--quiet');
const force = args.has('--force');
const onInstall = args.has('--on-install');
const inCI = Boolean(process.env.CI);
const log = (msg) => !quiet && console.log(msg);

const cookiesDir = path.join(root, 'cookies');
const stampFile = path.join(cookiesDir, '.bundled-hash');
const cliFile = path.join(root, 'dist', 'cli.js');

function run(command, options = {}) {
  return spawnSync(command, {
    cwd: root,
    shell: true,
    stdio: quiet && !options.show ? 'ignore' : 'inherit',
    ...options,
  });
}

function newestMtime(dir) {
  let newest = 0;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = statSync(full);
    newest = Math.max(newest, stat.isDirectory() ? newestMtime(full) : stat.mtimeMs);
  }
  return newest;
}

function cookieFiles() {
  if (!existsSync(cookiesDir)) return [];
  return readdirSync(cookiesDir)
    .filter((name) => /\.(txt|json)$/i.test(name) && name.toLowerCase() !== 'readme.txt')
    .sort()
    .map((name) => path.join(cookiesDir, name));
}

function main() {
  // npm also runs `prepare` for `npm publish` / `npm pack`; those have their own steps.
  const command = process.env.npm_command;
  if (onInstall && command && !['install', 'ci', 'i'].includes(command)) return;
  if (!existsSync(path.join(root, 'src'))) return; // installed as a dependency, nothing to build

  mkdirSync(cookiesDir, { recursive: true });
  // Git hooks for contributors; silently skipped when this is not a git checkout.
  if (onInstall && existsSync(path.join(root, '.git')))
    spawnSync('npx husky', { cwd: root, shell: true, stdio: 'ignore' });
  let needsBuild = force || !existsSync(cliFile);

  // 1. cookies -> encrypted bundle (only when the files changed)
  const files = cookieFiles();
  if (files.length > 0) {
    const hash = createHash('sha256');
    for (const file of files) hash.update(path.basename(file)).update(readFileSync(file));
    const digest = hash.digest('hex');
    const previous = existsSync(stampFile) ? readFileSync(stampFile, 'utf8').trim() : '';
    if (digest !== previous) {
      log(`Bundling ${files.length} cookie file(s) …`);
      const result = run(`node scripts/bundle-cookies.mjs ${files.map((f) => JSON.stringify(f)).join(' ')}`, {
        show: true,
      });
      if (result.status === 0) {
        writeFileSync(stampFile, digest);
        needsBuild = true;
      } else {
        console.warn('Could not bundle the cookie files (see above). Continuing without them.');
      }
    }
  }

  // 2. build
  if (!needsBuild && newestMtime(path.join(root, 'src')) > statSync(cliFile).mtimeMs) needsBuild = true;
  if (needsBuild) {
    log('Building …');
    const result = run('npm run build', { show: true });
    if (result.status !== 0) {
      console.warn('Build failed (see above). Fix the error and run `npm run setup`.');
      if (!onInstall) process.exitCode = 1;
      return;
    }
  }

  // 3. yt-dlp engine (downloaded from GitHub, checksum-verified). Skipped in CI and on `npm start`.
  if (!args.has('--no-engine') && !inCI && existsSync(cliFile)) {
    log('Checking the yt-dlp engine …');
    const result = run(`node ${JSON.stringify(cliFile)} engine`, { show: true });
    if (result.status !== 0)
      console.warn('Could not install yt-dlp now; streamfetch-dl will retry on first use.');
  }

  if (!quiet) {
    console.log('\nReady. Start with:  npm start');
    console.log('Put cookie files in the cookies/ folder; npm start bundles them automatically.');
  }
}

try {
  main();
} catch (error) {
  console.warn(`setup: ${error instanceof Error ? error.message : error}`);
  if (!onInstall) process.exitCode = 1;
}
