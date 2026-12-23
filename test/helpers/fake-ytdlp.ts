import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const isWindows = process.platform === 'win32';

export interface FakeYtDlp {
  path: string;
  /** Every invocation so far: its argv and, if `--cookies` was given, the file content at that moment. */
  calls(): Promise<{ argv: string[]; cookies?: string }[]>;
}

/**
 * A stand-in "yt-dlp" (a Node script) that answers --version / -J / --list-extractors with canned JSON and
 * records its arguments. Exercises streamfetch-dl's argument building without any network.
 */
export async function createFakeYtDlp(
  info: Record<string, unknown>,
  options: {
    botCheckWhenCookieIncludes?: string;
    /**
     * Answer with the video but only a storyboard picture (no audio or video) and a WARNING line, like YouTube does for
     * a login it only gives SABR streams, or when the challenge cannot be solved. `anonymous` also applies it when no
     * cookies file is given. `bare` answers the way YouTube does when every player client failed (a bot check with
     * `--ignore-no-formats-error`): no formats at all and no duration, only a thumbnail.
     */
    noFormats?: { whenCookieIncludes?: string; anonymous?: boolean; warning: string; bare?: boolean };
  } = {},
): Promise<FakeYtDlp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-dl-fake-ytdlp-'));
  const log = path.join(dir, 'calls.jsonl');
  const script = path.join(dir, 'yt-dlp');
  await mkdir(dir, { recursive: true });
  await writeFile(
    script,
    `#!/usr/bin/env node
const fs = require('node:fs');
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2026.11.23'); process.exit(0); }
const entry = { argv };
const i = argv.indexOf('--cookies');
if (i !== -1) { try { entry.cookies = fs.readFileSync(argv[i + 1], 'utf8'); } catch {} }
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + '\\n');
const refuse = ${JSON.stringify(options.botCheckWhenCookieIncludes ?? '')};
if (refuse && entry.cookies && entry.cookies.includes(refuse)) { process.stderr.write("ERROR: [youtube] abc: Sign in to confirm you're not a bot\\n"); process.exit(1); }
const empty = ${JSON.stringify(options.noFormats ?? null)};
if (empty && argv.includes('-J') && ((empty.whenCookieIncludes && entry.cookies && entry.cookies.includes(empty.whenCookieIncludes)) || (empty.anonymous && !entry.cookies))) {
  const info = ${JSON.stringify(info)};
  if (empty.bare) { info.formats = []; delete info.duration; info.thumbnails = [{ url: 'https://i.ytimg.com/vi/abc123/maxresdefault.jpg', width: 1280, height: 720 }]; }
  else info.formats = [{ format_id: 'sb0', ext: 'mhtml', protocol: 'mhtml', url: 'https://i.ytimg.com/sb/abc/storyboard3_L0/default.jpg', vcodec: 'none', acodec: 'none', format_note: 'storyboard', width: 48, height: 27 }];
  process.stderr.write('WARNING: ' + empty.warning + '\\n');
  process.stdout.write(JSON.stringify(info)); process.exit(0);
}
if (argv.includes('--list-extractors')) { console.log('youtube\\nvimeo\\ngeneric'); process.exit(0); }
if (argv.includes('-J')) { process.stdout.write(${JSON.stringify(JSON.stringify(info))}); process.exit(0); }
process.stderr.write('ERROR: fake yt-dlp cannot do this\\n');
process.exit(1);
`,
  );
  await chmod(script, 0o755);
  return {
    path: script,
    async calls() {
      try {
        const text = await readFile(log, 'utf8');
        return text
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { argv: string[]; cookies?: string });
      } catch {
        return [];
      }
    },
  };
}

/** A small yt-dlp info dict shaped like real output (one video-only, one audio-only format). */
export const SAMPLE_INFO: Record<string, unknown> = {
  id: 'abc123',
  title: 'Sample',
  webpage_url: 'https://example.com/watch/abc123',
  extractor_key: 'Example',
  duration: 10,
  uploader: 'Someone',
  formats: [
    {
      format_id: 'v1',
      ext: 'mp4',
      vcodec: 'avc1.640028',
      acodec: 'none',
      width: 1920,
      height: 1080,
      fps: 30,
      tbr: 3000,
      url: 'https://cdn.example.com/v1.mp4',
      protocol: 'https',
    },
    {
      format_id: 'a1',
      ext: 'm4a',
      vcodec: 'none',
      acodec: 'mp4a.40.2',
      abr: 128,
      tbr: 128,
      url: 'https://cdn.example.com/a1.m4a',
      protocol: 'https',
    },
  ],
};
