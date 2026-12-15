# Project and bot guide

How to use every part of streamfetch-dl inside your own project, bot or website. All examples use ES modules; with
CommonJS write `const { StreamFetch } = require('streamfetch-dl')` and use `async` functions instead of top-level `await`.

Contents: [1. Set up once](#1-set-up-once) · [2. Download basics](#2-download-basics) · [3. Discord](#3-discord-bot) ·
[4. Telegram](#4-telegram-bot) · [5. WhatsApp](#5-whatsapp-bot) · [6. Web API](#6-web-api-express) ·
[7. Playlists, search, batches](#7-playlists-search-and-batches) · [8. Progress, cancel, timeouts](#8-progress-cancel-and-timeouts) ·
[9. Errors](#9-errors) · [10. Feature cheat sheet](#10-feature-cheat-sheet) · [11. Production tips](#11-production-tips)

---

## 1. Set up once

Create **one** `StreamFetch` for the whole program and reuse it. Creating it checks your setup and installs yt-dlp the first
time, so do it at start-up, not for every request.

```js
// streamfetch-dl.js
import { StreamFetch } from 'streamfetch-dl';

export const yt = await StreamFetch.create({
  // everything is optional:
  // proxy: 'http://user:pass@host:port',
  // ytdlpChannel: 'nightly',          // get site fixes sooner
  logger: { debug() {}, info: console.log, warn: console.warn, error: console.error },
});

// close it when your program stops (removes temporary files)
process.on('SIGINT', async () => {
  await yt.close();
  process.exit(0);
});
```

Then in other files: `import { yt } from './streamfetch-dl.js';`

## 2. Download basics

```js
import { yt } from './streamfetch-dl.js';

// 1. Look first (fast, nothing is downloaded)
const info = await yt.getInfo('https://youtu.be/aqz-KE-bpKQ');
console.log(info.title, info.durationSec, info.author);
console.log(info.qualities.map((q) => `${q.label} ~${Math.round((q.estSizeBytes ?? 0) / 1e6)} MB`));

// 2. Download (reuse `info` so nothing is looked up twice)
const result = await yt.download(info, { quality: '720p', outputDir: './downloads' });
console.log(result.path, result.sizeBytes);
```

`download` returns `{ path, sizeBytes, container, video, audio, subtitleFiles, info, warnings }`. `path` is the file to use or send.

Pick the best quality that fits a size limit (useful for bots with upload limits):

```js
function pickQuality(info, maxMB) {
  const fit = info.qualities.find((q) => (q.estSizeBytes ?? Infinity) <= maxMB * 1e6);
  return fit ? `${fit.height}p` : 'worst';
}
await yt.download(info, { quality: pickQuality(info, 25), outputDir: './tmp' });
```

## 3. Discord bot

Using discord.js v14. Downloads take time, so reply "thinking" first. Check Discord's current upload limit for your
server level (often 10 to 25 MB without boosts) and pick a size to match.

```js
import { Client, GatewayIntentBits, AttachmentBuilder } from 'discord.js';
import { rm } from 'node:fs/promises';
import { yt } from './streamfetch-dl.js';

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'download') return;
  const link = interaction.options.getString('link', true);
  const audio = interaction.options.getBoolean('audio') ?? false;

  await interaction.deferReply();
  try {
    const info = await yt.getInfo(link);
    const result = await yt.download(
      info,
      audio
        ? { type: 'audio', audioFormat: 'mp3', outputDir: './tmp' }
        : { quality: pickQuality(info, 24), outputDir: './tmp' },
    );
    await interaction.editReply({ content: info.title, files: [new AttachmentBuilder(result.path)] });
    await rm(result.path, { force: true }); // free the disk
  } catch (error) {
    await interaction.editReply(friendly(error)); // see section 9
  }
});

client.login(process.env.DISCORD_TOKEN);
```

## 4. Telegram bot

Using grammY. The Bot API accepts uploads up to about 50 MB (check Telegram's current limit).

```js
import { Bot, InputFile } from 'grammy';
import { rm } from 'node:fs/promises';
import { yt } from './streamfetch-dl.js';

const bot = new Bot(process.env.BOT_TOKEN);

bot.command('mp3', async (ctx) => {
  const link = ctx.match;
  if (!link) return ctx.reply('Usage: /mp3 <link>');
  await ctx.reply('Downloading…');
  try {
    const result = await yt.download(link, { type: 'audio', audioFormat: 'mp3', outputDir: './tmp' });
    await ctx.replyWithAudio(new InputFile(result.path), { title: result.info.title });
    await rm(result.path, { force: true });
  } catch (error) {
    await ctx.reply(friendly(error));
  }
});

bot.command('video', async (ctx) => {
  const info = await yt.getInfo(ctx.match);
  const result = await yt.download(info, { quality: pickQuality(info, 48), outputDir: './tmp' });
  await ctx.replyWithVideo(new InputFile(result.path), { caption: info.title });
  await rm(result.path, { force: true });
});

bot.start();
```

## 5. WhatsApp bot

Using Baileys (`@whiskeysockets/baileys`). WhatsApp compresses videos and limits file size (roughly 16 MB for
video messages; documents can be larger), so use a lower quality or send a document.

```js
import { rm } from 'node:fs/promises';
import { yt } from './streamfetch-dl.js';

// inside your message handler; `sock` is your Baileys socket, `jid` the chat id
async function handleDownload(sock, jid, link, wantAudio = false) {
  try {
    if (wantAudio) {
      const r = await yt.download(link, { type: 'audio', audioFormat: 'mp3', outputDir: './tmp' });
      await sock.sendMessage(jid, { audio: { url: r.path }, mimetype: 'audio/mpeg' });
      await rm(r.path, { force: true });
      return;
    }
    const info = await yt.getInfo(link);
    const r = await yt.download(info, { quality: pickQuality(info, 15), outputDir: './tmp' });
    await sock.sendMessage(jid, { video: { url: r.path }, caption: info.title });
    await rm(r.path, { force: true });
  } catch (error) {
    await sock.sendMessage(jid, { text: friendly(error) });
  }
}

// a GIF or picture link works the same way: type 'image' saves the file exactly as the site serves it
// const r = await yt.download(link, { type: 'image', outputDir: './tmp' });
// await sock.sendMessage(jid, { image: { url: r.path } });
```

## 6. Web API (Express)

```js
import express from 'express';
import { yt } from './streamfetch-dl.js';

const app = express();

// GET /info?url=...  -> title and available qualities
app.get('/info', async (req, res) => {
  try {
    const info = await yt.getInfo(String(req.query.url));
    res.json({
      title: info.title,
      author: info.author,
      durationSec: info.durationSec,
      thumbnail: info.thumbnails[0]?.url,
      qualities: info.qualities.map((q) => q.label),
    });
  } catch (error) {
    res.status(400).json({ error: error.code ?? 'ERROR', message: error.message, hint: error.hint });
  }
});

// GET /audio?url=...  -> streams the audio straight to the browser (nothing saved on disk)
app.get('/audio', async (req, res) => {
  const controller = new AbortController();
  req.on('close', () => controller.abort()); // stop when the visitor leaves
  try {
    const stream = await yt.stream(String(req.query.url), { type: 'audio', signal: controller.signal });
    res.setHeader('Content-Type', stream.format.mimeType ?? 'audio/mpeg');
    stream.pipe(res);
  } catch (error) {
    res.status(400).json({ error: error.code ?? 'ERROR', message: error.message });
  }
});

// GET /download?url=...&q=720p -> saves a merged file, sends it, then deletes it
app.get('/download', async (req, res) => {
  try {
    const r = await yt.download(String(req.query.url), {
      quality: String(req.query.q ?? '720p'),
      outputDir: './tmp',
    });
    res.download(r.path, () => import('node:fs/promises').then((fs) => fs.rm(r.path, { force: true })));
  } catch (error) {
    res.status(400).json({ error: error.code ?? 'ERROR', message: error.message });
  }
});

app.listen(3000);
```

Streams are for a single stream of audio or a ready-made video; a merged video+audio file needs `download`.

## 7. Playlists, search and batches

```js
// Search, then download the first results as mp3
const found = await yt.search('lofi hip hop', { limit: 5 }); // site: 'youtube' (default)
await yt.downloadMany(
  found.entries.map((e) => e.url),
  { type: 'audio', audioFormat: 'mp3', concurrency: 3, outputDir: './music' },
);

// Other search sites: soundcloud, niconico, bilibili, bandcamp ...
const sc = await yt.search('ambient', { site: 'soundcloud', limit: 3 });

// A playlist or channel: list it, or download part of it
const list = await yt.getPlaylist('https://www.youtube.com/playlist?list=PL...');
console.log(list.title, list.entries.length);
const results = await yt.downloadMany(['https://www.youtube.com/playlist?list=PL...'], {
  playlistItems: '1:10', // yt-dlp syntax: 1:10, 1,3,5, -5:
  quality: '720p',
  concurrency: 2,
  onItemDone: (item) => console.log(item.ok ? 'done' : 'failed', item.input),
});

// Is a link a single video or a playlist?
const target = await yt.resolve(someLink); // { kind: 'video', info } or { kind: 'playlist', playlist }
```

A failing item never stops the others: look at each `item.ok` and `item.error`.

## 8. Progress, cancel and timeouts

```js
// progress events (for every download, ~10 per second at most)
yt.on('progress', (p) => {
  // p = { videoId, stage: 'video'|'audio'|'merge'|'convert'|'done', percent, bytes, total, speedBps, etaSec }
  console.log(`${p.videoId} ${p.stage} ${p.percent.toFixed(0)}%`);
});
yt.on('warning', (w) => console.warn(w.message)); // e.g. "720p not available; using 480p"
yt.on('retry', (r) => console.log('retrying', r.stage, r.reason));

// per-download progress callback
await yt.download(link, { onProgress: (p) => update(p.percent) });

// cancel any time (and a timeout in one go)
const controller = new AbortController();
setTimeout(() => controller.abort(), 5 * 60_000); // give up after 5 minutes
try {
  await yt.download(link, { signal: controller.signal });
} catch (e) {
  if (e.code === 'ABORTED') console.log('cancelled'); // temporary files are already cleaned up
}
```

For chat bots, edit one message every few seconds with the percent instead of sending a message per event.

## 9. Errors

Every error has `code`, `message` and a `hint`. Turn them into friendly text:

```js
import { isStreamFetchError } from 'streamfetch-dl';

export function friendly(error) {
  if (!isStreamFetchError(error)) return 'Something went wrong. Please try again.';
  switch (error.code) {
    case 'INVALID_URL':
      return 'That does not look like a valid link.';
    case 'UNSUPPORTED_URL':
      return 'This website or page is not supported.';
    case 'VIDEO_UNAVAILABLE':
      return 'This video is unavailable or was removed.';
    case 'PRIVATE_VIDEO':
      return 'This video is private.';
    case 'AGE_RESTRICTED':
      return 'This video is age-restricted.';
    case 'MEMBERS_ONLY':
      return 'This video is for channel members only.';
    case 'REGION_BLOCKED':
      return 'This video is not available in my region.';
    case 'AUTH_REQUIRED':
      return 'This needs a login, so I cannot download it.';
    case 'DRM_PROTECTED':
      return 'This video is DRM-protected and cannot be downloaded.';
    case 'LIVE_STREAM':
      return 'This is a live stream. Try again after it ends.';
    case 'BOT_CHECK':
    case 'RATE_LIMITED':
      return 'The site is busy or blocking me right now. Try again in a few minutes.';
    case 'FILE_EXISTS':
      return 'That file already exists.';
    default:
      return `Download failed: ${error.message}`;
  }
}
```

All codes are listed in the [API reference](./API.md#errors).

## 10. Feature cheat sheet

| I want to...                       | Code                                                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Best quality (up to 8K)            | `yt.download(link)`                                                                                               |
| A specific quality                 | `{ quality: '1080p' }`, `'720p60'`, `'4k'`, `'8k'`, `'144p'`, `'worst'`                                           |
| HDR                                | `{ quality: '2160p', hdr: true }`                                                                                 |
| Fail instead of lowering quality   | `{ quality: '2160p', strict: true }`                                                                              |
| mp3 / m4a / opus / flac / wav      | `{ type: 'audio', audioFormat: 'mp3', audioBitrate: '320k' }`                                                     |
| The audio exactly as stored        | `{ type: 'audio', audioFormat: 'original' }`                                                                      |
| Another audio language             | `{ audioLanguage: 'de' }`                                                                                         |
| mkv or webm instead of mp4         | `{ container: 'mkv' }`                                                                                            |
| Pick exact formats                 | `info.formats` → `{ videoFormatId: '137', audioFormatId: '251' }`                                                 |
| **Every format as separate files** | `yt.downloadFormats(link, { formats: 'all', outputDir: './all' })`                                                |
| Only some formats                  | `yt.downloadFormats(link, { formats: ['137', '251'] })` or `{ kinds: ['audio'] }`                                 |
| A GIF or picture                   | `yt.download(link, { type: 'image' })` (also happens automatically for image-only links)                          |
| Thumbnails                         | `yt.downloadThumbnails(link, { all: true })`                                                                      |
| Subtitles as files                 | `{ subtitles: { languages: ['en', 'hi'] } }` → `video.en.srt`                                                     |
| Subtitles inside the video         | `{ subtitles: { languages: ['en'], mode: 'embed' } }`                                                             |
| Auto-generated captions            | `{ subtitles: { languages: ['en'], auto: true } }`                                                                |
| Only a part of the video           | `{ range: { start: '1:00', end: '2:30' } }`                                                                       |
| Choose the file name               | `{ filename: '{author} - {title}' }` (tokens: title, id, author, height, fps, quality, date, formatId, extractor) |
| Don't re-download existing files   | `{ skipExisting: true }`                                                                                          |
| Chapters, tags, cover art          | on by default; turn off with `{ embedMetadata: false, embedThumbnail: false }`                                    |
| Record a live stream               | `{ live: true }` (or `{ live: { fromStart: true } }`)                                                             |
| Any yt-dlp feature                 | `{ native: true, ytdlpArgs: ['--sponsorblock-remove', 'sponsor'] }`                                               |
| Your own yt-dlp format rule        | `{ formatSelector: 'bv*[height<=1080]+ba/b' }`                                                                    |
| Raw data about a link              | `yt.getRawInfo(link)`                                                                                             |
| Which sites exist                  | `await yt.sites()`                                                                                                |
| Use a proxy / fake country         | `StreamFetch.create({ proxy: '…', location: 'US' })`                                                              |
| Log in / password-protected video  | `StreamFetch.create({ username, password })`, `{ videoPassword }` or `{ netrc: true }`                            |
| Get site fixes sooner              | `StreamFetch.create({ ytdlpChannel: 'nightly' })`, or `await yt.updateEngine()`                                   |
| Use your own ffmpeg or yt-dlp      | `StreamFetch.create({ ffmpegPath, ytdlpPath })`                                                                   |

## 11. Production tips

- **One instance** per process; call `close()` on shutdown.
- **Delete files** after you send them (`fs.rm(result.path)`), and use a dedicated `outputDir` such as `./tmp`.
- **Limit concurrency** (2 to 3). Sites block clients that hammer them. streamfetch-dl already paces its requests.
- **Keep the engine fresh.** yt-dlp and gallery-dl update themselves once a day (and are test-run before they replace the working copy). A bot that runs for weeks can also call `yt.updateEngine()` itself; if a new version ever misbehaves, `yt.rollbackEngine()` goes back.
- **Check size before downloading** with `info.qualities[i].estSizeBytes` and choose a smaller quality for upload limits.
- **Datacenter IPs** are often blocked by video sites. If you get `BOT_CHECK` errors on a server, use a `proxy`.
- **Log with `-v`-style detail** by passing a `logger` whose `debug` prints, when something fails.
- **Disk space:** merging needs room for the video, the audio and the result at the same time.
- **Security:** never pass user input into `ytdlpArgs` or `formatSelector`. Treat those as developer-only options.

## Pictures, links and an API for your app

```js
// Any link: video, audio or pictures. yt-dlp first, gallery-dl when yt-dlp does not know the link.
const out = await yt.downloadAny(link, { outputDir: './tmp' });
if (out.kind === 'images')
  console.log(out.result.files); // pictures saved
else console.log(out.result.path); // one video or audio file

// Direct links for your own player or download button (use them from the same machine, soon)
const { combined, video, audio } = await yt.getLinks(link);

// A ready HTTP API for a website or app (no code needed besides this)
import { createServer } from 'streamfetch-dl/server';
createServer({ port: 3000, apiKey: 'change-me', allowedHosts: ['youtube.com', 'youtu.be'] });
```

`npx streamfetch-dl init` writes a working example and a server file into your project. Details: [API reference](API.md#http-api-streamfetch-dlserver).
