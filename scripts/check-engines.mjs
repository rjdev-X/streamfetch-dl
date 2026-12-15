// Looks up the newest yt-dlp and gallery-dl releases and records them in engines.json
// (the versions this package was last verified with). Also moves the pinned gallery-dl fallback tag.
//
//   node scripts/check-engines.mjs            update engines.json + src/gallery/resolve.ts when something is newer
//   node scripts/check-engines.mjs --dry-run  only report
//
// With GITHUB_OUTPUT set (GitHub Actions) it writes: changed, ytdlp, gallerydl.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const enginesFile = path.join(root, 'engines.json');
const resolveFile = path.join(root, 'src/gallery/resolve.ts');
const dryRun = process.argv.includes('--dry-run');

async function getJson(url, headers = {}) {
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'streamfetch-dl-release-bot', ...headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return response.json();
}

async function latestYtDlp() {
  const token = process.env.GITHUB_TOKEN;
  const release = await getJson(
    'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest',
    token ? { authorization: `Bearer ${token}` } : {},
  );
  return String(release.tag_name);
}

async function latestGalleryDl() {
  const release = await getJson('https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest');
  return String(release.tag_name);
}

const versionLike = /^v?\d+(\.\d+)+([.-][\w.]+)?$/;
const current = JSON.parse(readFileSync(enginesFile, 'utf8'));
const next = { ...current };
const problems = [];

for (const [name, lookup] of [
  ['yt-dlp', latestYtDlp],
  ['gallery-dl', latestGalleryDl],
]) {
  try {
    const tag = await lookup();
    if (!versionLike.test(tag)) throw new Error(`unexpected version "${tag}"`);
    next[name] = tag.replace(/^v/, '');
  } catch (error) {
    // A failed lookup must never look like "no change": say so, keep the old value.
    problems.push(`${name}: ${error.message}`);
  }
}

const changed = Object.keys(next).filter((name) => next[name] !== current[name]);
for (const name of Object.keys(next)) {
  console.log(
    `${name.padEnd(11)} ${current[name]} -> ${next[name]}${next[name] === current[name] ? ' (unchanged)' : ''}`,
  );
}
for (const problem of problems) console.warn(`::warning::could not check ${problem}`);

if (changed.length && !dryRun) {
  writeFileSync(enginesFile, `${JSON.stringify(next, null, 2)}\n`);
  if (changed.includes('gallery-dl')) {
    const source = readFileSync(resolveFile, 'utf8');
    const updated = source.replace(/(export const PINNED_TAG = ')v[^']+(')/, `$1v${next['gallery-dl']}$2`);
    if (updated === source) throw new Error('PINNED_TAG not found in src/gallery/resolve.ts');
    writeFileSync(resolveFile, updated);
  }
}

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `changed=${changed.length > 0}\nytdlp=${next['yt-dlp']}\ngallerydl=${next['gallery-dl']}\nlookup_failed=${problems.length > 0}\n`,
  );
}
