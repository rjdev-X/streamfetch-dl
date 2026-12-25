<div id="top" align="center">

<img src="https://raw.githubusercontent.com/rjdev-X/streamfetch-dl/main/docs/assets/banner.svg" alt="streamfetch-dl: paste a link, get the file. Video, audio and pictures from 1,700+ sites." width="100%">

<br>

[![npm](https://img.shields.io/npm/v/streamfetch-dl?style=for-the-badge&color=3a2dff&label=npm)](https://www.npmjs.com/package/streamfetch-dl)
[![downloads](https://img.shields.io/npm/dm/streamfetch-dl?style=for-the-badge&color=e0147a&label=downloads)](https://www.npmjs.com/package/streamfetch-dl)
[![CI](https://img.shields.io/github/actions/workflow/status/rjdev-X/streamfetch-dl/ci.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/rjdev-X/streamfetch-dl/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-12131a?style=for-the-badge)](LICENSE)

![node](https://img.shields.io/badge/node-%E2%89%A522.12-339933?logo=node.js&logoColor=white)
![types](https://img.shields.io/badge/types-TypeScript-3178c6?logo=typescript&logoColor=white)
![ESM and CJS](https://img.shields.io/badge/module-ESM%20%2B%20CJS-f7df1e?logoColor=black)
![platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)
![yt-dlp](https://img.shields.io/badge/dynamic/json?label=tested%20with%20yt-dlp&query=%24%5B%22yt-dlp%22%5D&url=https%3A%2F%2Fraw.githubusercontent.com%2Frjdev-X%2Fstreamfetch-dl%2Fmain%2Fengines.json&color=3a2dff)
![gallery-dl](https://img.shields.io/badge/dynamic/json?label=gallery-dl&query=%24%5B%22gallery-dl%22%5D&url=https%3A%2F%2Fraw.githubusercontent.com%2Frjdev-X%2Fstreamfetch-dl%2Fmain%2Fengines.json&color=e0147a)

**Download video, audio and pictures from YouTube, TikTok, Instagram, X and 1,700+ more sites.**<br>
From your terminal, your Node.js code, or a ready-made HTTP API. No Python. No manual setup.

<br>

[![Docs website](https://img.shields.io/badge/%F0%9F%93%96%20Docs%20website-3a2dff?style=for-the-badge)](https://rjdev-x.github.io/streamfetch-dl/)
[![Quick start](https://img.shields.io/badge/%E2%9A%A1%20Quick%20start-e0147a?style=for-the-badge)](#-quick-start)
[![Recipes](https://img.shields.io/badge/%F0%9F%A7%AA%20Recipes-12131a?style=for-the-badge)](#-recipes)
[![FAQ](https://img.shields.io/badge/%E2%9D%93%20FAQ-12131a?style=for-the-badge)](#-faq)

<sub>[Install](#-install) &nbsp;|&nbsp; [Command line](#-command-line) &nbsp;|&nbsp; [Node.js](#-use-it-in-code) &nbsp;|&nbsp; [Pictures](#-pictures-and-gifs) &nbsp;|&nbsp; [HTTP API](#-http-api) &nbsp;|&nbsp; [Auto-update](#-it-updates-itself) &nbsp;|&nbsp; [Options](#-options) &nbsp;|&nbsp; [Servers](#-running-on-a-server) &nbsp;|&nbsp; [Help](#-faq)</sub>

</div>

<br>

<p align="center">
  <img src="https://raw.githubusercontent.com/rjdev-X/streamfetch-dl/main/docs/assets/demo.svg" alt="A terminal session: download a video, convert it to mp3, save pictures from a board" width="760">
</p>

## What you get

|                              |                                                                                                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Everything a site offers** | 144p to 8K, 24 to 120 fps, HDR10, HLG, Dolby Vision, H.264, HEVC, VP9 and AV1. Or every format as its own file.                                                                   |
| **All the audio formats**    | mp3, m4a, aac, opus, ogg, flac, wav, or the original stream with no re-encoding.                                                                                                  |
| **1,700+ sites for video**   | Everything [yt-dlp](https://github.com/yt-dlp/yt-dlp) supports: YouTube, Vimeo, TikTok, X, Facebook, SoundCloud, Twitch, Bilibili and more.                                       |
| **Pictures too**             | Galleries, boards, albums and profiles from hundreds of sites through [gallery-dl](https://github.com/mikf/gallery-dl). Links yt-dlp does not know fall back to it automatically. |
| **Inside any page**          | Playlists, channels, albums and profiles, as a tree you can open level by level. Search. Direct links.                                                                            |
| **Tools around the file**    | Subtitles, thumbnails, chapters, trimming, video to GIF, still frames, picture conversion and resizing.                                                                           |
| **Updates itself**           | New yt-dlp and gallery-dl releases are picked up daily, tested on your machine before use, and rolled back if they break.                                                         |
| **Easy to add**              | `npm install streamfetch-dl` and three lines of code. ffmpeg is bundled. TypeScript types, ESM and CommonJS included.                                                             |
| **Ready-made API**           | `streamfetch-dl/server` is an HTTP API for Express, Next.js, Vercel and plain Node, with input checks and an optional API key.                                                    |

<p align="right"><a href="#top">⬆ back to top</a></p>

## ⚡ Quick start

**Command line.** Nothing to install, just run it:

```bash
npx streamfetch-dl https://youtu.be/jNQXAC9IVRw          # best quality, saved in this folder
npx streamfetch-dl https://youtu.be/jNQXAC9IVRw -f mp3   # only the sound, as mp3
npx streamfetch-dl images https://www.reddit.com/r/EarthPorn/ --limit 10   # pictures
```

**In your project.** Three lines:

```bash
npm install streamfetch-dl
```

```js
import { StreamFetch } from 'streamfetch-dl';

const yt = await StreamFetch.create();
const file = await yt.download('https://youtu.be/jNQXAC9IVRw', {
  quality: '1080p',
  outputDir: './downloads',
});
console.log('Saved', file.path);
await yt.close();
```

Want a ready-to-run example and an HTTP API server in your project? Run `npx streamfetch-dl init`.

<p align="right"><a href="#top">⬆ back to top</a></p>

## 📦 Install

You need **Node.js 22.12 or newer** (the "LTS" version). Then pick your package manager:

```bash
npm install streamfetch-dl          # in a project
pnpm add streamfetch-dl
yarn add streamfetch-dl
bun add streamfetch-dl

npm install -g streamfetch-dl       # or: the `streamfetch-dl` command everywhere
streamfetch-dl doctor               # checks that everything works
```

<details>
<summary><b>How do I install Node.js?</b> (tap to open)</summary>

| System                         | Command                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| **Windows** (PowerShell / CMD) | `winget install OpenJS.NodeJS.LTS` (or download from nodejs.org), then reopen the terminal                                     |
| **macOS**                      | `brew install node` (or download from nodejs.org)                                                                              |
| **Ubuntu / Debian**            | `curl -fsSL https://deb.nodesource.com/setup_22.x \| sudo -E bash - && sudo apt-get install -y nodejs`                         |
| **Fedora / RHEL**              | `sudo dnf install nodejs` (needs version 22+; otherwise use nvm)                                                               |
| **Arch / Manjaro**             | `sudo pacman -S nodejs npm`                                                                                                    |
| **Alpine**                     | `apk add nodejs npm`                                                                                                           |
| **Any Linux / macOS (nvm)**    | `curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh \| bash`, reopen the terminal, then `nvm install 22` |
| **Docker**                     | `FROM node:22`                                                                                                                 |

Step-by-step help for Windows PowerShell, macOS, Ubuntu, Raspberry Pi, WSL and Docker: **[Install guide](docs/INSTALL.md)**.

</details>

<details>
<summary><b>Does it need Python, yt-dlp or ffmpeg?</b></summary>

No. On first use streamfetch-dl downloads yt-dlp (and gallery-dl when you ask for pictures) into a cache folder. ffmpeg comes with the package through `ffmpeg-static`, and if that is missing (for example after `npm install --omit=optional`) streamfetch-dl downloads the same build itself. yt-dlp is installed as its one-directory build, which needs no space in `/tmp` and starts fast, so it also works on bot panels with a tiny temp folder. Delete the cache folder at any time and it is fetched again.

Not supported: Termux on plain Android, and browsers, Cloudflare Workers and Vercel Edge (nothing there can run programs).

</details>

<p align="right"><a href="#top">⬆ back to top</a></p>

## 🖥 Command line

Replace `<link>` with a video, audio, GIF, playlist, channel or gallery link. Run `streamfetch-dl` with no link and it asks you questions step by step.

| I want to...                      | Command                                                                |
| --------------------------------- | ---------------------------------------------------------------------- |
| Download the best quality         | `streamfetch-dl <link>`                                                |
| Choose a quality                  | `streamfetch-dl <link> -q 720p` (also `1080p`, `4k`, `8k`, `144p`)     |
| Get HDR when available            | `streamfetch-dl <link> -q 2160p --hdr`                                 |
| Save only the sound as mp3        | `streamfetch-dl <link> -f mp3 -b 320k`                                 |
| Save into a folder                | `streamfetch-dl <link> -o ./downloads`                                 |
| See every quality and format      | `streamfetch-dl <link> --list`                                         |
| Save **every** format, separately | `streamfetch-dl <link> --all-formats -o ./everything`                  |
| Save only chosen formats          | `streamfetch-dl <link> --format-ids 137,251`                           |
| Subtitles                         | `streamfetch-dl <link> --subs en,hi` (add `--subs-mode embed`)         |
| Cut a part of the video           | `streamfetch-dl <link> --start 1:00 --end 2:30`                        |
| Thumbnails                        | `streamfetch-dl <link> --thumbnails` (or `--all-thumbnails`)           |
| A whole playlist                  | `streamfetch-dl <playlist-link> --playlist-items 1:10 --concurrency 3` |
| Search                            | `streamfetch-dl search "lofi beats" --site soundcloud -n 5`            |
| Direct links to every stream      | `streamfetch-dl links <link>`                                          |
| What is inside a channel/playlist | `streamfetch-dl tree <link> --depth 1`                                 |
| List supported sites              | `streamfetch-dl sites vimeo`                                           |
| Pictures from a gallery           | `streamfetch-dl images <link> --limit 20 -o ./pics`                    |
| Video to GIF                      | `streamfetch-dl gif <file-or-link> --start 0:10 --duration 4`          |
| One frame from a video            | `streamfetch-dl frame <file-or-link> --at 1:23 --to png`               |
| Convert or resize a picture       | `streamfetch-dl convert photo.png --to webp --width 1280`              |
| Update or roll back the engines   | `streamfetch-dl engine --update` / `--rollback` / `--gallery`          |
| Check your setup                  | `streamfetch-dl doctor`                                                |

Every flag is explained in the **[CLI reference](docs/CLI.md)**.

<details>
<summary><b>Sites that need a login, a proxy, or any other yt-dlp feature</b></summary>

```bash
streamfetch-dl <link> --cookies cookies.txt              # your own Netscape cookies file
streamfetch-dl <link> --cookies-from-browser chrome      # or read them from a browser
streamfetch-dl <link> --proxy socks5://127.0.0.1:9050
streamfetch-dl <link> --username me --password secret
streamfetch-dl <link> --native --ytdlp-arg --sponsorblock-remove --ytdlp-arg sponsor   # hand it to yt-dlp
streamfetch-dl <link> --live                             # record a live stream
```

</details>

<p align="right"><a href="#top">⬆ back to top</a></p>

## 🧩 Use it in code

```js
import { StreamFetch, isStreamFetchError } from 'streamfetch-dl'; // CommonJS: const { StreamFetch } = require('streamfetch-dl');

const yt = await StreamFetch.create(); // 1. create it once and reuse it

const info = await yt.getInfo(link); // 2. look at a link
console.log(
  info.title,
  info.qualities.map((q) => q.label),
); // ['4320p', '2160p60 HDR10', '1080p', ...]

yt.on('progress', (p) => console.log(`${p.stage}: ${p.percent.toFixed(0)}%`));
await yt.download(info, { quality: '720p', outputDir: './downloads' }); // video
await yt.download(info, { type: 'audio', audioFormat: 'mp3' }); // sound
await yt.download(info, {
  range: { start: '1:00', end: '2:30' },
  subtitles: { languages: ['en'], mode: 'embed' },
});

await yt.close(); // 3. clean up when you are done
```

Errors have a `code` and a `hint` that tells you what to try:

```js
try {
  await yt.download(link);
} catch (error) {
  if (isStreamFetchError(error))
    console.log(error.code, error.hint); // e.g. PRIVATE_VIDEO, REGION_BLOCKED, BOT_CHECK
  else throw error;
}
```

### Every function, in plain words

| Function                                        | What it does                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| `StreamFetch.create(options)`                   | Creates it and checks everything is ready.                                           |
| `getInfo(link)`                                 | Title, length, thumbnails, qualities, formats and subtitles of a link.               |
| `download(link, options)`                       | Downloads one video, audio file, GIF or picture. Returns where it was saved.         |
| `downloadMany([links], options)`                | Many links at once. Playlists and channels expand. One failure does not stop others. |
| `downloadFormats(link, options)`                | Every format (or chosen ones) as separate original files.                            |
| `downloadThumbnails(link, options)`             | The best thumbnail, or all sizes.                                                    |
| `stream(link, options)`                         | One format as a Node stream, with no temporary file.                                 |
| `getLinks(link, { manifests })`                 | Direct links sorted into picture+sound, picture only, sound only, pictures.          |
| `extract(link, { depth, items })`               | Structure of a playlist, channel, album or profile as a tree.                        |
| `search(text, { site, limit })`                 | Search YouTube, SoundCloud, Bilibili and more.                                       |
| `resolve(link)` / `getPlaylist(link)`           | One video or a playlist? List what is in a playlist.                                 |
| `sites()` / `getRawInfo(link)`                  | Every supported site / everything yt-dlp found, untouched.                           |
| `images(link)` / `downloadImages(link)`         | List or save the pictures of a gallery, board or profile.                            |
| `downloadAny(link)`                             | Video, audio or pictures: picks yt-dlp or gallery-dl by looking at the link.         |
| `makeGif` / `extractFrame` / `convertImage`     | GIF from a video, one frame, convert and resize a picture.                           |
| `getEngine` / `updateEngine` / `rollbackEngine` | Control yt-dlp. The same three exist for gallery-dl as `getGalleryEngine` and so on. |
| `close()`                                       | Removes temporary files.                                                             |

Complete guides for **Discord, Telegram and WhatsApp bots, Express APIs, queues, progress bars and cancelling** are in the **[Project and bot guide](docs/GUIDE.md)**. Every option and type: **[API reference](docs/API.md)**.

<details>
<summary><b>Options for <code>download</code></b></summary>

| Option                            | Default          | Meaning                                                                               |
| --------------------------------- | ---------------- | ------------------------------------------------------------------------------------- |
| `type`                            | `'video'`        | `'video'`, `'audio'` or `'image'`.                                                    |
| `quality`                         | `'best'`         | `'best'`, `'worst'`, `'1080p'`, `'720p60'`, `'4k'`, `'8k'`, `'144p'`...               |
| `hdr`                             | `false`          | Prefer HDR if the video has it.                                                       |
| `audioFormat`                     | `'m4a'`          | `'mp3'`, `'m4a'`, `'aac'`, `'opus'`, `'ogg'`, `'flac'`, `'wav'`, `'original'`.        |
| `container`                       | `'mp4'`          | `'mp4'`, `'mkv'` or `'webm'`.                                                         |
| `videoFormatId` / `audioFormatId` | auto             | Pick exact formats from `info.formats`.                                               |
| `outputDir`                       | current folder   | Where to save the file.                                                               |
| `filename`                        | `{title} [{id}]` | File name pattern: `{title}`, `{id}`, `{author}`, `{height}`, `{date}`, `{formatId}`. |
| `subtitles`                       | none             | `{ languages: ['en'], auto: true, mode: 'file' \| 'embed' \| 'both' }`.               |
| `range`                           | whole video      | `{ start: '1:00', end: '2:30' }` to download a part.                                  |
| `audioLanguage`                   | original         | Pick an audio language, like `'en'` or `'de'`.                                        |
| `overwrite` / `skipExisting`      | `false`          | Replace the file / skip quietly if it exists.                                         |
| `native`, `ytdlpArgs`             | off              | Hand the whole download to yt-dlp and pass any of its flags.                          |
| `signal`                          | none             | An `AbortSignal` so you can cancel.                                                   |

If the quality you ask for does not exist, the next lower one is used (add `strict: true` for an error instead). Videos are saved as mp4 when possible, otherwise mkv, and you are told. HDR is used only when you ask for it.

</details>

<p align="right"><a href="#top">⬆ back to top</a></p>

## 🖼 Pictures and GIFs

Pictures come from [gallery-dl](https://github.com/mikf/gallery-dl): Reddit, Pinterest, Pixiv, X, Flickr, Imgur, art sites and hundreds more. You do not have to think about which engine to use:

```js
await yt.downloadAny(link, { outputDir: './downloads' }); // video, audio or pictures: it looks at the link and picks the right engine
```

Pinterest pins, Instagram photo posts and carousels, and other links that hold only pictures are saved with gallery-dl. If gallery-dl cannot run for the link, the best original picture is saved instead (`result.source === 'thumbnail'`).

```js
const list = await yt.images('https://www.reddit.com/r/EarthPorn/', { limit: 20 }); // look first
console.log(list.items.map((i) => ({ url: i.url, size: `${i.width}x${i.height}` })));

const saved = await yt.downloadImages('https://www.reddit.com/r/EarthPorn/', {
  limit: 20,
  outputDir: './pictures',
});
console.log(saved.count, 'pictures in', saved.dir); // files already there are counted as skipped, not downloaded again
```

And the ffmpeg tools, which never replace a file unless you pass `overwrite: true`:

```js
await yt.makeGif('./clip.mp4', { start: '0:10', duration: 4, width: 480, fps: 12 });
await yt.extractFrame('./clip.mp4', { at: '1:23', format: 'webp' });
await yt.convertImage('./photo.png', { format: 'jpg', width: 1280, quality: 90 });
```

> [!NOTE]
> gallery-dl publishes ready-made builds for Windows and Linux (x64) only. On a Mac or an ARM machine install it yourself (`pip install gallery-dl`) and pass `gallerydlPath` / `--gallerydl-path`. Video and audio are not affected.

<p align="right"><a href="#top">⬆ back to top</a></p>

## 🌐 HTTP API

Need links, qualities or downloads for a website or an app? `streamfetch-dl/server` is a finished API. It validates every input, refuses private and local addresses, limits parallel downloads, and can require an API key.

```js
import { createServer } from 'streamfetch-dl/server';

createServer({
  port: 3000,
  apiKey: 'change-me', // ?key=... or an x-api-key header
  allowedHosts: ['youtube.com', 'youtu.be'], // only these sites (recommended for a public server)
});
```

Already have a server? `app.use('/api/media', createHandler({ ... }))` (Express), or `export default createHandler({ ... })` in a Next.js `pages/api` file. `npx streamfetch-dl init` writes a working example.

| Call                                              | You get                                                                       |
| ------------------------------------------------- | ----------------------------------------------------------------------------- |
| `?action=info&url=<link>`                         | Title, thumbnail, duration and qualities (`kind`: video, picture or playlist) |
| `?action=links&url=<link>` (+ `&manifests=1`)     | Direct links, best first                                                      |
| `?action=formats&url=<link>`                      | Every format with all its details                                             |
| `?action=raw&url=<link>`                          | The complete data yt-dlp found                                                |
| `?action=extract&url=<link>&depth=1&items=1:10`   | Structure of a playlist, channel or album                                     |
| `?action=search&q=lofi&site=youtube&limit=10`     | Search results                                                                |
| `?action=images&url=<link>&limit=20`              | Pictures of a gallery                                                         |
| `?action=stream&url=<link>&type=audio&format=mp3` | The file itself, as a download                                                |
| `?action=sites&filter=vimeo`                      | Supported sites                                                               |

<p align="right"><a href="#top">⬆ back to top</a></p>

## 🔄 It updates itself

Sites change every week, and yt-dlp changes with them. streamfetch-dl keeps up for you:

1. **Checks once a day** for a new yt-dlp (GitHub) and gallery-dl (Codeberg).
2. **Downloads to a side file** and verifies it. yt-dlp is checked against its published SHA-256 sums; gallery-dl publishes none, so a local hash is recorded.
3. **Runs it** (`--version`) on your machine before trusting it. If it does not run, the old one stays.
4. **Swaps and keeps a backup** of the working version.
5. **Rolls back in one command** if a release breaks something: `streamfetch-dl engine --rollback`.

Prefer to be in control? `ytdlpAutoUpdate: false` (CLI: `--no-auto-update`), or point to your own copies with `ytdlpPath` and `gallerydlPath`. The nightly `nightly` and `master` yt-dlp channels are available through `ytdlpChannel`.

This repository updates itself too: a [nightly workflow](.github/workflows/release.yml) looks for new engine releases, runs the full test suite with them, and publishes a new package version only when everything passes. How to set that up for your fork: [docs/RELEASING.md](docs/RELEASING.md).

<p align="right"><a href="#top">⬆ back to top</a></p>

## 🧪 Recipes

<details>
<summary><b>Discord bot: send a song as mp3</b></summary>

```js
import { StreamFetch } from 'streamfetch-dl';
const yt = await StreamFetch.create();

client.on('messageCreate', async (message) => {
  const [command, link] = message.content.split(' ');
  if (command !== '!mp3' || !link) return;
  const song = await yt.download(link, { type: 'audio', audioFormat: 'mp3', outputDir: './tmp' });
  await message.reply({ files: [song.path] });
});
```

</details>

<details>
<summary><b>Telegram bot (grammY)</b></summary>

```js
import { Bot, InputFile } from 'grammy';
import { StreamFetch } from 'streamfetch-dl';
import { rm } from 'node:fs/promises';

const yt = await StreamFetch.create();
const bot = new Bot(process.env.BOT_TOKEN);

bot.on('message:text', async (ctx) => {
  const song = await yt.download(ctx.message.text, { type: 'audio', audioFormat: 'mp3', outputDir: './tmp' });
  await ctx.replyWithAudio(new InputFile(song.path));
  await rm(song.path);
});
bot.start();
```

</details>

<details>
<summary><b>Archive a playlist, skipping what you already have</b></summary>

```js
const results = await yt.downloadMany([playlistLink], {
  playlist: true,
  playlistItems: '1:25',
  concurrency: 3,
  quality: '720p',
  outputDir: './archive',
  skipExisting: true,
  onItemDone: (item) => console.log(item.ok ? 'saved' : 'failed', item.input),
});
```

</details>

<details>
<summary><b>Send audio straight to a browser (no temporary file)</b></summary>

```js
import http from 'node:http';
import { StreamFetch } from 'streamfetch-dl';

const yt = await StreamFetch.create();

http
  .createServer(async (req, res) => {
    const link = new URL(req.url, 'http://x').searchParams.get('url');
    const audio = await yt.stream(link, { type: 'audio' });
    res.setHeader('content-type', 'audio/' + audio.format.container);
    audio.pipe(res);
  })
  .listen(3000);
```

</details>

<details>
<summary><b>Map a whole channel</b></summary>

```js
const tree = await yt.extract(channelLink, { depth: 1 }); // channel, its playlists, the videos in them
console.log(tree.totals); // { media: 120, groups: 6 }
```

</details>

More recipes and the live docs: **[rjdev-x.github.io/streamfetch-dl](https://rjdev-x.github.io/streamfetch-dl/)**.

<p align="right"><a href="#top">⬆ back to top</a></p>

## ⚙ Options

<details>
<summary><b>Options for <code>StreamFetch.create</code></b></summary>

| Option                        | Meaning                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `proxy`                       | HTTP, HTTPS or SOCKS proxy, e.g. `socks5://host:1080`.                                     |
| `location`                    | Pretend to be in a country (region-locked videos), like `'US'`.                            |
| `username`, `password`        | Log in on sites that need an account.                                                      |
| `videoPassword`               | Password for protected videos (for example on Vimeo).                                      |
| `ffmpegPath`                  | Use your own ffmpeg instead of the bundled one.                                            |
| `ffmpegAutoInstall`           | Download ffmpeg when none is found (default `true`).                                       |
| `ytdlpPath`, `gallerydlPath`  | Use your own yt-dlp / gallery-dl instead of the managed copies.                            |
| `ytdlpChannel`                | `'stable'` (default), `'nightly'` or `'master'`.                                           |
| `ytdlpAutoUpdate`             | `'daily'` (default), `'weekly'` or `false`. gallery-dl follows it by default.              |
| `gallerydlAutoInstall`        | Set `false` to never download gallery-dl.                                                  |
| `tempDir`, `cacheDir`         | Where temporary files and the cache go (`cacheDir: false` keeps nothing).                  |
| `logger`                      | Your own logger with `debug`, `info`, `warn`, `error`.                                     |
| `cookies`                     | Your own cookies.txt path, `Cookie` header, or a list. Skips the cookie server.            |
| `cookiesUrl`, `cookiesApiKey` | Cookie server to fetch logins from (YouTube and other sites; or `false`), and its API key. |

</details>

<details>
<summary><b>Cookie server</b></summary>

Without a `cookies` option, streamfetch-dl takes its logins from a cookie server, so you do not add cookies yourself:

- **YouTube links** get a YouTube session (`GET <url>/api/sessions`).
- **Links on any other site** (Instagram, X, Facebook, TikTok, Pinterest, Reddit, ...) get the login the server holds for that
  site. streamfetch-dl asks which sites the server knows (`GET <url>/api/sites`), matches the link's host, then fetches that site's
  logins (`GET <url>/api/sessions?site=<id>`). Only the site's id is sent, never the link.

The lists are cached for five minutes. If a site refuses a login, streamfetch-dl moves to the next one of that site and tells the
server (`POST <url>/api/report`). If the server cannot be reached, bundled YouTube sessions are used. Each request identifies the
client as `streamfetch-dl/<version> (node/<version>; <os>; <arch>)`.

```ts
const yt = await StreamFetch.create({ cookiesUrl: 'https://your-server.example.com' }); // your own server
const anon = await StreamFetch.create({ cookiesUrl: false }); // never contact a server
```

`--anonymous` on the command line turns off the server and every built-in session. The `STREAMFETCH_COOKIES_URL` environment variable also works (`off` disables it).

</details>

<details>
<summary><b>Environment variables</b></summary>

| Variable                      | Meaning                                                           |
| ----------------------------- | ----------------------------------------------------------------- |
| `STREAMFETCH_YTDLP_PATH`      | Use this yt-dlp binary                                            |
| `STREAMFETCH_GALLERYDL_PATH`  | Use this gallery-dl binary                                        |
| `STREAMFETCH_FFMPEG_PATH`     | Use this ffmpeg binary                                            |
| `STREAMFETCH_YTDLP_CHANNEL`   | `stable`, `nightly` or `master`                                   |
| `STREAMFETCH_CACHE_DIR`       | Where the engines are kept                                        |
| `STREAMFETCH_TMPDIR`          | Where temporary files go                                          |
| `STREAMFETCH_COOKIES_URL`     | Cookie server (`off` disables)                                    |
| `STREAMFETCH_PASSWORD`        | Account password for `--username` (keeps it out of shell history) |
| `STREAMFETCH_NO_UPDATE_CHECK` | Silence the "new version of streamfetch-dl" hint in the terminal  |

</details>

<p align="right"><a href="#top">⬆ back to top</a></p>

## 🏗 Running on a server

streamfetch-dl works on VPS servers, Docker, GitHub Actions and most Node.js panels (like Pterodactyl). It needs Node.js 22.12+, internet access to `github.com` (to fetch yt-dlp the first time) and a writable folder.

- If a panel does not allow running programs from `/tmp`, set `STREAMFETCH_TMPDIR=./tmp`.
- **Vercel and other serverless hosts:** it starts, and falls back to a temporary cache on read-only systems. But every cold start fetches the tools again and time limits cut long downloads. Use it there for info, links and search, and run big downloads on a VPS or container.
- Some websites block server (datacenter) IP addresses. A `proxy` usually fixes that.

<p align="right"><a href="#top">⬆ back to top</a></p>

## ❓ FAQ

<details>
<summary><b>YouTube says "Sign in to confirm you're not a bot"</b></summary>

Mostly happens on servers and shared networks. Export cookies from a browser where you are signed in and pass `--cookies cookies.txt` (or `cookies: 'cookies.txt'` in code), or use `--cookies-from-browser chrome`. Or use a `proxy`. Use an account you can afford to lose access to, and respect the site's terms.

</details>

<details>
<summary><b>Does it download DRM-protected video (Netflix-style)?</b></summary>

No, never. Protected streams are reported as `DRM_PROTECTED`.

</details>

<details>
<summary><b>Pictures do not work on my Mac or ARM machine</b></summary>

gallery-dl has no ready-made build for them. Install it yourself (`pip install gallery-dl`) and pass `--gallerydl-path` / `gallerydlPath`. Until then, a Pinterest pin or photo post still saves its one best picture.

</details>

<details>
<summary><b>A site stopped working</b></summary>

`streamfetch-dl engine --update`, or try `--ytdlp-channel nightly` for fixes that are not in a stable release yet. If a new version caused it, `streamfetch-dl engine --rollback`.

</details>

<details>
<summary><b>More fixes</b></summary>

| Problem                           | What to do                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| "ffmpeg not found"                | It could not be downloaded: set `STREAMFETCH_FFMPEG_PATH`, or `npm rebuild ffmpeg-static`. |
| "yt-dlp not found" / cannot run   | Make sure `github.com` is reachable, or install yt-dlp and set `STREAMFETCH_YTDLP_PATH`.   |
| `npm` is not recognised (Windows) | Close and reopen the terminal after installing Node.js.                                    |
| PowerShell blocks `npm`           | Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, or use CMD.                     |
| `EACCES` on `npm install -g`      | Use nvm, or `npm config set prefix ~/.npm-global`.                                         |
| Not available in your country     | Use a `proxy` in another country, or `location: 'US'`.                                     |
| Private or members-only video     | It needs a login: `username` / `password` where the site supports it, or your cookies.     |

Run `streamfetch-dl doctor` and attach its output when you [open an issue](https://github.com/rjdev-X/streamfetch-dl/issues). More: [Troubleshooting](docs/TROUBLESHOOTING.md).

</details>

## 📚 More documentation

| Document                                                  | What is inside                                            |
| --------------------------------------------------------- | --------------------------------------------------------- |
| [Docs website](https://rjdev-x.github.io/streamfetch-dl/) | Searchable CLI reference, recipes, FAQ                    |
| [Install guide](docs/INSTALL.md)                          | Windows, macOS, Linux, Ubuntu, WSL, Docker, Raspberry Pi  |
| [Project and bot guide](docs/GUIDE.md)                    | Discord, Telegram, WhatsApp, Express, queues, progress    |
| [API reference](docs/API.md)                              | Every function, option, type and error                    |
| [CLI reference](docs/CLI.md)                              | Every terminal flag and exit code                         |
| [Troubleshooting](docs/TROUBLESHOOTING.md)                | Fixes for common problems                                 |
| [Architecture](docs/ARCHITECTURE.md)                      | How the source is organised, for contributors             |
| [Releasing](docs/RELEASING.md)                            | Automatic publishing to npm, step by step                 |
| [Examples](examples)                                      | Ready-to-run code (ESM, CommonJS, TypeScript, everything) |
| [Changelog](CHANGELOG.md)                                 | What changed in each version                              |

## 🤝 Contributing

```bash
git clone https://github.com/rjdev-X/streamfetch-dl && cd streamfetch-dl
npm install      # installs everything and builds the project
npm test         # unit and integration tests (offline, with fake engines)
npm start -- <link> -q 720p
```

In VS Code you can also press **F5**. Please run `npm run lint`, `npm run typecheck` and `npm test` before opening a pull request.

## ⚖ Legal

> [!WARNING]
> Use streamfetch-dl only for content you own, public-domain or Creative Commons material, or content you have permission to download. Downloading other content may break a website's Terms of Service and copyright law where you live. streamfetch-dl does not bypass DRM and is not connected to YouTube, Google or any supported website.

streamfetch-dl is [MIT licensed](LICENSE). yt-dlp is public domain ([Unlicense](https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE)) and gallery-dl is GPL-2.0 ([license](https://github.com/mikf/gallery-dl/blob/master/LICENSE)); streamfetch-dl downloads them at run time and runs them as separate programs instead of shipping them. The ffmpeg binaries downloaded by `ffmpeg-static` are GPL-licensed builds, installed as a separate dependency; no ffmpeg binary is inside the streamfetch-dl package. To use your own build, set `STREAMFETCH_FFMPEG_PATH`.

<p align="center">
  <a href="#top">⬆ back to top</a> &nbsp;|&nbsp; <a href="https://github.com/rjdev-X/streamfetch-dl">⭐ star on GitHub</a> &nbsp;|&nbsp; <a href="https://www.npmjs.com/package/streamfetch-dl">npm</a>
</p>
