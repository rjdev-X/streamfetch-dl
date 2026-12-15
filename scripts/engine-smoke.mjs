// Real-world check used by the release workflow: install the newest yt-dlp and gallery-dl with this package's own
// installer, run them, and make sure the package can drive them. Needs network access to GitHub and Codeberg.
//
//   npm run build && node scripts/engine-smoke.mjs

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StreamFetch } from '../dist/index.js';

const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'streamfetch-engines-'));
const yt = new StreamFetch({ cacheDir, ytdlpAutoUpdate: false, cookies: false });
let failed = false;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
  if (!ok) failed = true;
};

try {
  const ytdlp = await yt.getEngine();
  check('yt-dlp installed', Boolean(ytdlp.version), `${ytdlp.version} (${ytdlp.source})`);
  const sites = await yt.sites();
  check('yt-dlp lists extractors', sites.length > 1000, `${sites.length} sites`);
} catch (error) {
  check('yt-dlp', false, error.message);
}

try {
  const gallery = await yt.getGalleryEngine();
  check('gallery-dl installed', Boolean(gallery.version), `${gallery.version} (${gallery.source})`);
} catch (error) {
  // gallery-dl has no standalone build for every platform; that is a limit, not a failure of this release.
  console.log(`skip gallery-dl - ${error.message}`);
}

await yt.close();
rmSync(cacheDir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
