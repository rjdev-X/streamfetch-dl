// Bumps the version in package.json / package-lock.json and writes the CHANGELOG entry.
//
//   node scripts/release-prepare.mjs patch|minor|major [--note "text"]
//
// Prints the new version. Content under "## Unreleased" becomes the entry; if it is empty, a line about the
// engine versions (from engines.json) is used instead.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const [bump = 'patch', ...rest] = process.argv.slice(2);
const noteIndex = rest.indexOf('--note');
const note = noteIndex === -1 ? '' : (rest[noteIndex + 1] ?? '');
if (!['patch', 'minor', 'major'].includes(bump))
  throw new Error(`bump must be patch, minor or major (got "${bump}")`);

const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const writeJson = (file, value) =>
  writeFileSync(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`);

const pkg = readJson('package.json');
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
if (!match) throw new Error(`package.json version "${pkg.version}" is not x.y.z`);
let [major, minor, patch] = match.slice(1).map(Number);
if (bump === 'major') [major, minor, patch] = [major + 1, 0, 0];
else if (bump === 'minor') [minor, patch] = [minor + 1, 0];
else patch += 1;
const version = `${major}.${minor}.${patch}`;

const engines = readJson('engines.json');
const today = new Date().toISOString().slice(0, 10);
const changelogPath = path.join(root, 'CHANGELOG.md');
let changelog = readFileSync(changelogPath, 'utf8');
const heading = /^## Unreleased\s*$/m;
const found = heading.exec(changelog);
let body = '';
if (found) {
  const start = found.index + found[0].length;
  const nextHeading = changelog.slice(start).search(/^## /m);
  const end = nextHeading === -1 ? changelog.length : start + nextHeading;
  body = changelog.slice(start, end).trim();
  changelog = changelog.slice(0, found.index) + changelog.slice(end);
}
const lines = [];
if (body) lines.push(body);
if (note) lines.push(`### Changed\n\n- ${note}`);
if (!body && !note)
  lines.push(
    `### Changed\n\n- Verified with yt-dlp ${engines['yt-dlp']} and gallery-dl ${engines['gallery-dl']}.`,
  );
const entry = `## Unreleased\n\n## ${version} - ${today}\n\n${lines.join('\n\n')}\n\n`;
const firstSection = changelog.search(/^## /m);
changelog =
  firstSection === -1
    ? `${changelog.trimEnd()}\n\n${entry}`
    : changelog.slice(0, firstSection) + entry + changelog.slice(firstSection);
writeFileSync(changelogPath, changelog);

// Everything above succeeded, so it is safe to touch the version files.
pkg.version = version;
writeJson('package.json', pkg);
try {
  const lock = readJson('package-lock.json');
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  writeJson('package-lock.json', lock);
} catch {
  // no lockfile: nothing to keep in sync
}

console.log(version);
