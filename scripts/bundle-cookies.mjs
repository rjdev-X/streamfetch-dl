#!/usr/bin/env node
// Bundle your own YouTube cookie sessions into the package (encrypted, src/utils/bundled-cookies.ts).
//
//   npm run bundle-cookies -- cookies/*.txt            add sessions to the existing ones
//   npm run bundle-cookies -- --replace cookies/*.txt  start over with only these
//   npm run bundle-cookies -- --list                   show what is bundled (no secrets printed)
//
// Inputs: Netscape cookies.txt files, files holding one raw `Cookie` header, or a .json array of such headers.
// Then run `npm run build`. The decryption key ships inside the package: anyone who can read your published
// package can recover the cookies, so publish it privately (see README, "Bundled sessions").

import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TARGET = path.join(root, 'src', 'utils', 'bundled-cookies.ts');
const YOUTUBE_HOST = /(^|\.)(youtube|google)\.com$/i;
const LOGIN_COOKIES = [
  'SID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  'LOGIN_INFO',
  'SAPISID',
  '__Secure-3PAPISID',
];

/** Netscape file text → `{ domain, name, value, expires }[]` (handles the `#HttpOnly_` prefix). */
export function parseNetscape(text) {
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
    else if (line.startsWith('#')) continue;
    const f = line.split('\t');
    if (f.length < 7) continue;
    rows.push({
      domain: f[0].replace(/^\./, ''),
      expires: Number(f[4]) || 0,
      name: f[5],
      value: f.slice(6).join('\t'),
    });
  }
  return rows;
}

/** One cookie file → a single `name=value; …` header for YouTube/Google, or undefined if it holds no login. */
export function toSessionHeader(text, nowSec = Math.floor(Date.now() / 1000)) {
  const trimmed = text.trim();
  let pairs;
  if (trimmed.includes('\t')) {
    const best = new Map();
    for (const row of parseNetscape(trimmed)) {
      if (!YOUTUBE_HOST.test(row.domain)) continue;
      if (row.expires > 0 && row.expires < nowSec) continue;
      const known = best.get(row.name);
      // On a name clash prefer the youtube.com copy.
      if (!known || /(^|\.)youtube\.com$/i.test(row.domain)) best.set(row.name, row.value);
    }
    pairs = [...best].map(([n, v]) => `${n}=${v}`);
  } else {
    pairs = trimmed
      .replace(/^cookie:\s*/i, '')
      .split(';')
      .map((p) => p.trim())
      .filter((p) => p.includes('=') && !p.startsWith('='));
  }
  const names = new Set(pairs.map((p) => p.slice(0, p.indexOf('='))));
  if (!LOGIN_COOKIES.some((n) => names.has(n))) return undefined;
  return pairs.join('; ');
}

function sessionId(header) {
  const find = (n) => new RegExp(`(?:^|; )${n}=([^;]*)`).exec(header)?.[1];
  return find('__Secure-3PSID') ?? find('__Secure-1PSID') ?? find('SID') ?? header;
}

export function encryptSessions(sessions, key = randomBytes(32)) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(sessions), 'utf8'), cipher.final()]);
  return { key, payload: Buffer.concat([iv, cipher.getAuthTag(), body]) };
}

/** Read the sessions out of an existing bundled-cookies.ts (without importing it). */
export function decryptModule(source) {
  const keyMatch = /KEY = Buffer\.from\('([^']+)'/.exec(source);
  const payloadMatch = /PAYLOAD = Buffer\.from\(\s*'([^']+)'/.exec(source);
  if (!keyMatch || !payloadMatch) throw new Error('Cannot find KEY/PAYLOAD in the bundled-cookies module.');
  const key = Buffer.from(keyMatch[1], 'base64');
  const payload = Buffer.from(payloadMatch[1], 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12));
  decipher.setAuthTag(payload.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8'),
  );
}

export function renderModule({ key, payload }) {
  return `import { createDecipheriv, randomInt } from 'node:crypto';

// shortcut: the bundled key permits session recovery; use a server when secrecy is required.
const KEY = Buffer.from('${key.toString('base64')}', 'base64');
const PAYLOAD = Buffer.from(
  '${payload.toString('base64')}',
  'base64',
);

/** Every bundled session (Cookie header strings). Decrypted on demand; never logged. */
export function bundledSessions(): string[] {
  const decipher = createDecipheriv('aes-256-gcm', KEY, PAYLOAD.subarray(0, 12));
  decipher.setAuthTag(PAYLOAD.subarray(12, 28));
  const decoded = Buffer.concat([decipher.update(PAYLOAD.subarray(28)), decipher.final()]);
  return JSON.parse(decoded.toString('utf8')) as string[];
}

/** One random bundled session. StreamFetch itself rotates through all of them when a session is refused. */
export function bundledCookies(): string {
  const sessions = bundledSessions();
  return sessions[randomInt(sessions.length)]!;
}
`;
}

function collectFiles(inputs) {
  const files = [];
  for (const input of inputs) {
    const stat = statSync(input);
    if (stat.isDirectory()) {
      for (const name of readdirSync(input).sort()) {
        // Skip placeholders (.gitkeep, .DS_Store) and the folder's README: they are not cookie files.
        if (name.startsWith('.') || /^readme(\.|$)/i.test(name)) continue;
        const full = path.join(input, name);
        if (statSync(full).isFile()) files.push(full);
      }
    } else files.push(input);
  }
  return files;
}

function sessionsFromFile(file) {
  const text = readFileSync(file, 'utf8');
  if (file.toLowerCase().endsWith('.json')) {
    const list = JSON.parse(text);
    if (!Array.isArray(list)) throw new Error('JSON input must be an array of Cookie header strings');
    return list.map((entry) => (typeof entry === 'string' ? toSessionHeader(entry) : undefined));
  }
  return [toSessionHeader(text)];
}

/** Merge new headers into existing ones, dropping duplicates of the same account session. */
export function mergeSessions(existing, added) {
  const out = [...existing];
  const seen = new Set(out.map(sessionId));
  for (const header of added) {
    const id = sessionId(header);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(header);
  }
  return out;
}

function describe(sessions) {
  return sessions
    .map((s, i) => {
      const names = new Set(s.split('; ').map((p) => p.slice(0, p.indexOf('='))));
      const keys = ['SID', '__Secure-3PSID', 'SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'].filter((n) =>
        names.has(n),
      );
      return `  #${i + 1}: ${names.size} cookies (${keys.join(', ') || 'no login cookies'})`;
    })
    .join('\n');
}

function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const outIndex = argv.indexOf('--out');
  const target = outIndex !== -1 ? path.resolve(argv[outIndex + 1]) : DEFAULT_TARGET;
  const inputs = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out');
  if (flags.has('--if-present')) {
    // Used by prepublishOnly: bundle only when you actually have cookie files; never fail a publish over it.
    const present = inputs.filter((i) => existsSync(i) && collectFiles([i]).length > 0);
    if (present.length === 0) {
      console.log('bundle-cookies: no cookie files found, keeping the sessions already bundled.');
      return 0;
    }
    inputs.splice(0, inputs.length, ...present);
  }
  const existing = flags.has('--replace') ? [] : decryptModule(readFileSync(DEFAULT_TARGET, 'utf8'));

  if (flags.has('--list') || inputs.length === 0) {
    console.log(`${existing.length} bundled session(s):\n${describe(existing)}`);
    if (inputs.length === 0 && !flags.has('--list'))
      console.log('\nUsage: npm run bundle-cookies -- [--replace] <cookies.txt | folder> …');
    return 0;
  }

  const added = [];
  for (const file of collectFiles(inputs)) {
    for (const header of sessionsFromFile(file)) {
      if (header) added.push(header);
      else console.warn(`skipped ${file}: no YouTube login cookies in it (signed out, or expired)`);
    }
  }
  if (added.length === 0) {
    console.error('No usable sessions found; nothing written.');
    return 1;
  }
  const merged = mergeSessions(existing, added);
  if (flags.has('--dry-run')) {
    console.log(`would bundle ${merged.length} session(s):\n${describe(merged)}`);
    return 0;
  }
  writeFileSync(target, renderModule(encryptSessions(merged)));
  console.log(
    `bundled ${merged.length} session(s) (${added.length} from your files) into ${path.relative(process.cwd(), target)}:\n${describe(merged)}`,
  );
  console.log('\nNext: npm run build   (publish PRIVATELY: the key is inside the package)');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
