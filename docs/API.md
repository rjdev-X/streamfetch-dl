# API

```ts
import { StreamFetch } from 'streamfetch-dl';
const yt = await StreamFetch.create(options);
// … use it …
await yt.close(); // removes temporary files; call it when you are done
```

## `StreamFetch.create(options?)`

Creates an instance. It checks your settings, login details and the yt-dlp binary up front (installing yt-dlp on first
use), so a bad path fails here instead of on the first download. `new StreamFetch(options)` skips that and does the
same work lazily. Every option is optional.

Nothing needs to be configured for normal use: `StreamFetch.create()` works out of the box.

| Option                            | Type                                 | Description                                                                                                                                                                                                                                                |
| --------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `username` `password` `twoFactor` | `string`                             | Account login for sites that need one. Kept in a private temporary file, never on the command line.                                                                                                                                                        |
| `videoPassword` / `netrc`         | `string` / `boolean`                 | Password-protected videos; `~/.netrc` credentials.                                                                                                                                                                                                         |
| `proxy`                           | `string`                             | HTTP(S) or SOCKS proxy URL. yt-dlp honours both; streamfetch-dl's own thumbnail fetches use HTTP(S) proxies via `undici`.                                                                                                                                  |
| `location`                        | `string`                             | Country code (`'US'`) for geo-bypass via `X-Forwarded-For`.                                                                                                                                                                                                |
| `impersonate`                     | `string`                             | Browser impersonation (`'chrome'`, `''` for any) for TLS-fingerprinting sites.                                                                                                                                                                             |
| `ytdlpPath`                       | `string`                             | Explicit yt-dlp binary (never updated). Otherwise `STREAMFETCH_YTDLP_PATH`, the managed copy, then `PATH`.                                                                                                                                                 |
| `ytdlpAutoInstall`                | `boolean`                            | Download yt-dlp when none is found. Default `true`.                                                                                                                                                                                                        |
| `ytdlpAutoUpdate`                 | `boolean \| 'daily' \| 'weekly'`     | Refresh the managed copy after a self-test, keeping the old one for rollback. Default `'daily'`; `false` turns it off.                                                                                                                                     |
| `gallerydlPath`                   | `string`                             | Explicit gallery-dl binary (pictures). Otherwise `STREAMFETCH_GALLERYDL_PATH`, the managed copy, then `PATH`.                                                                                                                                              |
| `gallerydlAutoInstall`            | `boolean`                            | Download gallery-dl from Codeberg when it is first needed. Default `true`.                                                                                                                                                                                 |
| `gallerydlAutoUpdate`             | `boolean \| 'daily' \| 'weekly'`     | Same rules as `ytdlpAutoUpdate`; follows it by default.                                                                                                                                                                                                    |
| `cookies`                         | `string \| string[] \| false`        | Your own cookies.txt path or `Cookie` header. Skips the cookie server. `false` = no cookies at all.                                                                                                                                                        |
| `cookiesUrl` `cookiesApiKey`      | `string \| false` / `string`         | Cookie server to fetch logins from: YouTube, plus Instagram, X, ... picked by the link (`false` never contacts one), and its API key.                                                                                                                      |
| `cookiesFromBrowser`              | `string`                             | Read cookies from an installed browser (`chrome`, `firefox:profile`, ...).                                                                                                                                                                                 |
| `ytdlpChannel`                    | `'stable' \| 'nightly' \| 'master'`  | Release channel. Default `stable` (or `STREAMFETCH_YTDLP_CHANNEL`).                                                                                                                                                                                        |
| `engine`                          | `'auto' \| 'ytdlp' \| 'direct'`      | Download path; `auto` = yt-dlp, except with a custom `extractor`.                                                                                                                                                                                          |
| `extractorArgs`                   | `Record<ie, Record<key, value>>`     | Any yt-dlp extractor args: `{ youtube: { player_client: ['tv', 'web'] } }`.                                                                                                                                                                                |
| `clients` `poToken` `visitorData` | `string[]` / `string`                | YouTube shortcuts for the above (`po_token` accepts `web.gvs+TOKEN` or a bare web token).                                                                                                                                                                  |
| `lang`                            | `string`                             | Interface language, e.g. `'en'` (YouTube).                                                                                                                                                                                                                 |
| `jsRuntime`                       | `string`                             | `name[:path]`. Default: the runtime streamfetch-dl runs on (Node, Bun or Deno).                                                                                                                                                                            |
| `remoteComponents`                | `string[]`                           | yt-dlp `--remote-components` (`ejs:github`). Default none; the standalone build bundles what it needs.                                                                                                                                                     |
| `ytdlpArgs`                       | `string[]`                           | Extra yt-dlp arguments for every run. Unchecked.                                                                                                                                                                                                           |
| `useYtdlpConfig`                  | `boolean`                            | Also read the user's yt-dlp config files. Default `false` (reproducible runs).                                                                                                                                                                             |
| `concurrentFragments` `rateLimit` | `number` / `string`                  | Parallel HLS/DASH fragments (default 4); per-process rate cap such as `'2M'`.                                                                                                                                                                              |
| `ffmpegPath`                      | `string`                             | Explicit ffmpeg. Otherwise `STREAMFETCH_FFMPEG_PATH`, then ffmpeg-static, then `PATH`, then a copy streamfetch-dl downloads once into `cacheDir`.                                                                                                          |
| `ffmpegAutoInstall`               | `boolean`                            | Download ffmpeg (checksum-verified, about 30 MB) when none is found. Default `true`.                                                                                                                                                                       |
| `requestPacing`                   | `{ maxConcurrent?, minIntervalMs? }` | Pacing of yt-dlp extractions. Default 2 in flight, 300 ms apart. A rate limit pauses the instance.                                                                                                                                                         |
| `cacheDir`                        | `string \| false`                    | Where yt-dlp's cache and the managed binary live. Default: per-OS cache directory.                                                                                                                                                                         |
| `tempDir`                         | `string`                             | Temporary download files, secrets and (for self-unpacking engines such as gallery-dl) the folders they unpack into. Default: the OS temp directory, or a folder next to the engine cache when that has too little room (a 100 MB RAM disk on many panels). |
| `fetch`                           | `typeof fetch`                       | Custom fetch for thumbnails, the direct engine and the yt-dlp download.                                                                                                                                                                                    |
| `logger`                          | `Logger`                             | `{ debug, info, warn, error }`. The library never writes to the console itself.                                                                                                                                                                            |
| `extractor`                       | `Extractor`                          | Advanced: replaces the yt-dlp extraction engine (see below).                                                                                                                                                                                               |

### Cookies: your own, or the cookie server's

By default streamfetch-dl takes its logins from a cookie server (`cookiesUrl`), so you add no cookies yourself:

- **YouTube links** use the server's YouTube sessions (bundled sessions if it is unreachable).
- **Links on any other site** use the server's login for that site, if it has one: it asks `GET <url>/api/sites` which sites
  it has logins for and which hosts belong to them, then fetches that site's logins with `GET <url>/api/sessions?site=<id>`.
  They go to yt-dlp and gallery-dl as a cookies file. Only the site's id is sent, never the link.
- A login the site refuses (bot check, login or age wall, HTTP 401) is reported (`POST <url>/api/report`) and the next login of
  that site is tried. Responses are cached for five minutes.
- Servers from before this feature answer `/api/sites` with 404: streamfetch-dl then uses YouTube sessions only.

`cookies` (a path, a `Cookie` header or a list), `cookiesFromBrowser`, `cookies: false` and `cookiesUrl: false` switch the
server off; `cookiesFile` / `cookiesFromBrowser` on a single `images()` call replace the server's login for that call.

## Methods

### `getInfo(urlOrId, { signal }?) → Promise<VideoInfo>`

Accepts any page URL yt-dlp understands, a bare 11-character YouTube ID, or a search expression. Returns metadata
(`id, title, author, durationSec, thumbnails, chapters, subtitles, extractor, …`) and the normalised `formats` list.
DRM formats and storyboards are already removed. It also returns:

- `qualities`: one entry per `(resolution, fps, dynamic range)`, best first, e.g.
  `{ label: '2160p60 HDR10', height: 2160, fps: 60, hdr: true, dynamicRange: 'HDR10', codecs: ['av01','vp9'], formatIds, estSizeBytes }`.
- `audioQualities`: audio streams, best first, e.g. `{ label: '133kbps opus', id: '251', … }`.
- `pictureOnly`: `true` when the page has no video or audio, only pictures (a Pinterest pin, for example). The pictures are in
  `thumbnails`; use `downloadAny()` or `downloadImages()` to save them.
- `warnings`: yt-dlp's warnings from extracting this link, present only when there were some. When a video has no formats they say
  why (no JavaScript runtime, an unsolved YouTube challenge, a login that only gets SABR streams); the `NO_SUITABLE_FORMAT`
  error repeats them.

Each `MediaFormat` has `id` (yt-dlp `format_id`), `protocol` (`https`, `m3u8_native`, `http_dash_segments`, …),
`container`, `vcodec`/`acodec`, `width`/`height`/`fps`, `dynamicRange`, `bitrate`, `contentLength`, `audioTrack`, and
`httpHeaders`. Sources that omit resolution or codecs are still downloadable.

### `getRawInfo(urlOrId) → Promise<Record<string, unknown>>`

yt-dlp's complete info dict (every field the site offers: `formats`, `subtitles`, `heatmap`, `comment_count`, …).

### `resolve(urlOrId, { playlist?, items?, signal? }) → Promise<ResolvedTarget>`

One request that answers "video or playlist?": `{ kind: 'video', info }` or `{ kind: 'playlist', playlist }`. A playlist whose
entries are photos (an Instagram carousel) has `playlist.hasPictures === true`.

### `getPlaylist(urlOrId, { items?, signal? }) → Promise<PlaylistInfo>`

Playlists, channels, tabs, albums, user pages and search results: `{ id, title, author?, entries: [{ id, url, title, author?, durationSec? }] }`.
Nested tabs are flattened and de-duplicated. `items` is yt-dlp's `--playlist-items` spec (`1:10,15`).

### `search(query, { limit = 10, site = 'youtube', signal? }) → Promise<PlaylistInfo>`

`site`: `youtube`, `youtubedate`, `soundcloud`, `niconico`, `google`, `yahoo`, `bilibili`, `bandcamp`, or any yt-dlp
`…search` prefix.

### `sites() → Promise<string[]>`

Every extractor of the installed yt-dlp (about 1,750).

### `download(urlOrInfo, options?) → Promise<DownloadResult>`

| Option                          | Default                       | Description                                                                                                                      |
| ------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `type`                          | `'video'`                     | `'video'` (merged with audio) or `'audio'`. Audio-only sources download as audio automatically.                                  |
| `quality`                       | `'best'`                      | `'best'`, `'worst'`, `'4320p'`, `'8k'`, `'1080p'`, `'720p60'`, `'1080p120'`, `'144p'`. Falls back downward.                      |
| `strict`                        | `false`                       | Throw instead of falling back to a lower quality.                                                                                |
| `hdr`                           | `false`                       | Prefer HDR streams (HDR10, HLG, Dolby Vision).                                                                                   |
| `container`                     | `'mp4'`                       | `'mp4'`, `'mkv'` or `'webm'`. Switches to mkv when the codecs can't be copied into the container.                                |
| `codecPreference`               | per container                 | For example `['av01', 'vp9', 'hevc', 'avc1']`.                                                                                   |
| `allowTranscode`                | `false`                       | Re-encode (slow) instead of switching to mkv.                                                                                    |
| `audioFormat`                   | `'m4a'`                       | `'mp3'`, `'m4a'`, `'aac'`, `'opus'`, `'ogg'`, `'flac'`, `'wav'`, or `'original'` (untouched, no ffmpeg).                         |
| `audioBitrate`                  | `'192k'`                      | Used when transcoding.                                                                                                           |
| `audioLanguage`                 | original track                | For multi-language videos, e.g. `'en'`, `'de'`.                                                                                  |
| `videoFormatId` `audioFormatId` | —                             | Exact formats from `info.formats` (v1's `videoItag`/`audioItag` still work).                                                     |
| `subtitles`                     | —                             | `{ languages: ['en','de'], auto?, mode?: 'file' \| 'embed' \| 'both' }`. Files are `<name>.<lang>.srt`.                          |
| `range`                         | —                             | `{ start?: '1:00' \| 60, end?: '2:30' }`. Trims with stream copy, so cuts land on keyframes. Subtitles are not cut to the range. |
| `outputDir`                     | `process.cwd()`               | Destination folder; created if needed.                                                                                           |
| `filename`                      | `'{title} [{id}]'`            | Tokens: `{title} {id} {author} {channel} {extractor} {height} {fps} {quality} {formatId} {date} {container}`.                    |
| `overwrite` / `skipExisting`    | `false`                       | Replace an existing file / return `{ skipped: true }` instead of throwing `FileExistsError`.                                     |
| `embedMetadata`                 | `true`                        | Title, artist, date, description, URL, and chapters.                                                                             |
| `embedThumbnail`                | audio: `true`, video: `false` | Cover art (mp4, mkv, m4a, mp3, flac).                                                                                            |
| `native`                        | `false`                       | Let yt-dlp perform the whole download and post-processing.                                                                       |
| `formatSelector`                | —                             | Raw yt-dlp `-f` expression; implies `native`.                                                                                    |
| `live`                          | —                             | `true` or `{ fromStart: true }` to record a live stream (native mode). Live streams are refused otherwise.                       |
| `ytdlpArgs`                     | —                             | Extra yt-dlp arguments for this download. With `native`, this unlocks SponsorBlock, split chapters, and more.                    |
| `engine`                        | instance setting              | Per-download `'ytdlp'` or `'direct'`.                                                                                            |
| `chunkSize` / `retries`         | 10 MiB / `5`                  | HTTP chunk size (`--http-chunk-size`) and retries.                                                                               |
| `signal`                        | —                             | `AbortSignal`. Aborting stops yt-dlp and ffmpeg (and their children); temp files are removed.                                    |
| `onProgress`                    | —                             | Per-download progress callback.                                                                                                  |

`DownloadResult`: `{ path, sizeBytes, container, video?, audio?, subtitleFiles?, info, durationMs, warnings, skipped? }`.

How a download runs (pipeline mode): the video and audio tracks download in parallel through yt-dlp, from the info
streamfetch-dl already extracted (so nothing is extracted twice), into a temp folder. ffmpeg merges or converts them and the
result is moved into place. If a stream URL expires mid-download, streamfetch-dl extracts again and resumes. In `native` mode
yt-dlp does all of this itself.

### `downloadFormats(urlOrInfo, options?) → Promise<FormatDownloadResult[]>`

Saves formats exactly as the site serves them: every resolution, codec, audio track and picture, each as its own file
(no merging, no re-encoding). Great for archiving or picking by hand.

| Option                       | Default                             | Description                                                                       |
| ---------------------------- | ----------------------------------- | --------------------------------------------------------------------------------- |
| `formats`                    | `'all'`                             | `'all'`, or a list of format ids from `info.formats`.                             |
| `kinds`                      | all kinds                           | Only these when `formats` is `'all'`: `'video'`, `'audio'`, `'muxed'`, `'image'`. |
| `outputDir` / `filename`     | cwd / `{title} [{id}] [{formatId}]` | Destination and name pattern (extra token `{kind}`).                              |
| `overwrite` / `skipExisting` | `false`                             | As for `download`.                                                                |
| `concurrency`                | `2`                                 | Parallel downloads.                                                               |

Each result is `{ format, ok, path?, sizeBytes?, skipped?, error? }`; one failing format does not stop the rest.

### `downloadThumbnails(urlOrInfo, { all?, outputDir?, filename?, overwrite?, signal? }) → Promise<ThumbnailDownloadResult[]>`

Saves the best thumbnail, or every size and format the site lists with `all: true`. Results: `{ path, url, width, height, sizeBytes }`.

### `getLinks(urlOrId, { manifests? }) → Promise<LinksResult>`

Direct links to every stream, without downloading anything: `{ id, title, durationSec, combined, video, audio, images,
manifests, expiresAt?, note }`. `combined` holds picture and sound together (usually capped at 720p on YouTube), `video` is
picture only (pair it with an `audio` link for HD), `images` are picture files and thumbnails (for a photo post such as a
Pinterest pin they are the pictures themselves and `pictureOnly` is `true`). Each item has `url`, a
readable `label`, `container`, sizes and codecs, and the `headers` the site wants. **Cookies and authorization headers are
never included.** `manifests: true` adds HLS/DASH playlists. Most sites tie links to the IP address that asked and expire
them (`expiresAt`, epoch ms), so use them from the same machine, soon.

### `extract(urlOrId, { depth?, items?, maxRequests?, signal? }) → Promise<ExtractTree>`

The inner structure of a link as a tree: `{ root, totals: { media, groups } }`. A node is either a leaf (one video, track or
picture) or a `MediaGroup` (`type`: `playlist`, `channel`, `tab`, `album`, `user`, `series`, `search`, ...) with `entries`.
`depth` (0-3, default 0) says how many levels of linked groups to open (channel → playlists → videos); groups that were not
opened have `loaded: false`. `items` is yt-dlp syntax (`1:20`); `maxRequests` (default 25) caps the extra requests.

### Pictures, galleries and GIFs

Links that serve a picture or GIF file (direct image links, GIF sites that yt-dlp supports) are downloaded **exactly as
served** with `download(link)`; `type: 'image'` forces it. `MediaFormat.kind` is `'image'` for these, and
`DownloadResult.image` holds the format.

Photo posts, boards, albums and profiles (Instagram posts, Reddit galleries, Pinterest, Flickr, Pixiv, ...) go through
[gallery-dl](https://github.com/mikf/gallery-dl), which is installed on first use and kept up to date like yt-dlp.

#### `images(url, { range?, limit?, sleep?, cookiesFile?, cookiesFromBrowser?, signal? }) → Promise<ImageList>`

Lists what is there without downloading: `{ items, queued, category?, subcategory? }`. Each `ImageItem` has `url`, `index`
(from 1), `filename`, `extension`, `width?`, `height?`, `category`, `subcategory`, `title?`, `author?`, `id?` and `raw`.
`range` is gallery-dl syntax (`1-10`, `5`, `3-`, `1,4,9-12`), `limit` stops after N files. Sites that only show pictures to a
signed-in account (Instagram, ...) use the login your cookie server has for that site automatically; `cookiesFile` (a Netscape
cookies.txt) or `cookiesFromBrowser` (`firefox`, `chrome:Profile 1`) replace it. Without any login the call fails with an
`AuthRequiredError` that explains how to provide one. When gallery-dl does not know the
link or cannot run here, but yt-dlp found a picture (Pinterest pins, Instagram photo posts), you get that picture
(`raw.source === 'yt-dlp'`).

#### `downloadImages(url, { outputDir?, filename?, overwrite?, onFile?, ...images options }) → Promise<{ files, skipped, dir, count, source? }>`

Saves the pictures (with the cookie server's login for the site when there is one, see "Cookies"). `files` are the ones written now, `skipped` the ones that were already there (add `overwrite: true` to replace them), `count` is `files.length + skipped.length`, every picture the link holds. `filename` is a
gallery-dl format such as `{id}_{num}.{extension}`. `onFile(path, index)` is called after each file. `source` is `'gallery-dl'`, or `'thumbnail'` when only the best original
picture yt-dlp found could be saved (gallery-dl unavailable for that link).

#### `downloadAny(url, options?) → Promise<{ kind: 'media', result } | { kind: 'images', result }>`

One call for "whatever this link is". Looks at the link with yt-dlp first; when yt-dlp does not know it, finds no format,
or sees only pictures (`pictureOnly` videos such as Pinterest pins, playlists with `hasPictures` such as Instagram photo
carousels), it uses gallery-dl. If gallery-dl does not know it either, you get yt-dlp's original error. `options` are the `download`
options, plus `images: { ...downloadImages options }` for the gallery case.

#### `makeGif(input, { start?, duration?, fps?, width?, loop?, output?, overwrite?, onProgress? }) → Promise<{ path, sizeBytes }>`

Video file to animated GIF (two-pass palette for good colours). Defaults: start `0`, duration `5` s, `12` fps, width
`480` px (never enlarged), loop forever (`-1` plays once). `start` accepts seconds or `1:30`.

#### `extractFrame(input, { at?, format?, width?, quality?, output?, overwrite? }) → Promise<{ path, sizeBytes }>`

One still frame. `format` is `jpg` (default), `png`, `webp`, `gif` or `bmp`; `quality` 1-100 for jpg and webp.

#### `convertImage(input, { format, width?, quality?, output?, overwrite? }) → Promise<{ path, sizeBytes }>`

Convert or resize a picture. The aspect ratio is kept and the picture is never enlarged. The original is never replaced
unless `output` points at it and `overwrite` is `true`.

### `stream(urlOrInfo, { type?, quality?, formatId?, audioLanguage?, signal? }) → Promise<Readable & { format, info }>`

Streams a single format without ffmpeg (through yt-dlp's stdout, or the direct engine). With the default
`type: 'audio'` you get the best audio as served; `type: 'video'` gives a combined stream.

### `downloadMany(inputs, { concurrency = 2, playlist?, playlistItems?, onItemDone, ...downloadOptions })`

Downloads several links; playlist, channel and search links expand into their videos and duplicates are skipped.
A failure in one item doesn't stop the others; each result is `{ input, ok, result?, error? }`.

### Engines: `getEngine()` / `updateEngine({ force? })` / `rollbackEngine()`

Report, update or roll back the yt-dlp binary (`{ path, source, version }`). `updateEngine` downloads the latest release,
verifies its SHA-256, **runs it** and only then replaces the working copy; the previous one is kept as a backup.
`rollbackEngine()` swaps the backup back in. The same three exist for gallery-dl as `getGalleryEngine()`,
`updateGalleryEngine({ force? })` and `rollbackGalleryEngine()` (gallery-dl publishes no checksum file, so a local hash is
recorded; its standalone builds exist for Windows and Linux x64 only, elsewhere use `gallerydlPath`).

With the default `ytdlpAutoUpdate: 'daily'` none of this needs to be called: the managed copies refresh themselves.

### `resolveFfmpeg()` / `describeExtractor()`

Which ffmpeg is used (`{ path, source }`), and the engine's settings. `streamfetch-dl doctor` and
`streamfetch-dl engine` use them.

## Events

```ts
yt.on('progress', (e: ProgressEvent) => {}); // { videoId, stage, bytes, total?, percent, speedBps?, etaSec? }
yt.on('warning', (w) => {}); // { videoId?, code, message } — quality fallback, container switch, missing subtitles
yt.on('retry', (r) => {}); // { videoId?, stage, attempt, reason, delayMs }
```

`stage` is one of `video`, `audio`, `merge`, `convert` or `done`. Events are throttled to about 10 per second.

## Errors

All errors extend `StreamFetchError` and have `code`, `message` and `hint`. Check them with `isStreamFetchError(err, code?)`.
That check works across the ESM and CJS copies of the package, which `instanceof` doesn't. yt-dlp's wording is mapped
onto these classes; its raw stderr is in `error.details.stderr`.

| Class                                                                                                                                                                                                                     | `code`                                                          | CLI exit |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------- |
| `InvalidUrlError`, `InvalidArgumentError`                                                                                                                                                                                 | `INVALID_URL`, `INVALID_ARGUMENT`                               | 2        |
| `VideoUnavailableError`, `PrivateVideoError`, `AgeRestrictedError`, `RegionBlockedError`, `MembersOnlyError`, `AuthRequiredError`, `DrmProtectedError`, `UnsupportedUrlError`, `LiveStreamError`, `NoSuitableFormatError` | …                                                               | 3        |
| `NetworkError`, `BotCheckError`, `RateLimitedError`, `PoTokenError`                                                                                                                                                       | `NETWORK`, `BOT_CHECK`, `RATE_LIMITED`, `PO_TOKEN`              | 4        |
| `FfmpegNotFoundError`, `FfmpegError`                                                                                                                                                                                      | `FFMPEG_NOT_FOUND`, `FFMPEG_FAILED`                             | 5        |
| `YtDlpNotFoundError`, `GalleryDlNotFoundError`, `EngineStartError`                                                                                                                                                        | `YTDLP_NOT_FOUND`, `GALLERYDL_NOT_FOUND`, `ENGINE_START_FAILED` | 6        |
| `FileExistsError`, `ExtractorError`, `YtDlpError`                                                                                                                                                                         | `FILE_EXISTS`, `EXTRACTOR`, `YTDLP_FAILED`                      | 1        |
| `AbortError`                                                                                                                                                                                                              | `ABORTED`                                                       | 130      |

## HTTP API: `streamfetch-dl/server`

A finished, safe-by-default API built on the same library (Node's `http` types, so it works with Express, Next.js and plain
Node).

```ts
import { createHandler, createServer } from 'streamfetch-dl/server';

createServer({ port: 3000, apiKey: 'change-me', allowedHosts: ['youtube.com', 'youtu.be'] }); // listens on its own

app.use('/api/media', createHandler({ apiKey: 'change-me' })); // Express
export default createHandler({ apiKey: 'change-me' }); // Next.js pages/api/media.ts
```

| Option              | Default           | Meaning                                                                                                                   |
| ------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `client`            | created           | An existing `StreamFetch` to reuse.                                                                                       |
| `options`           | `{}`              | `StreamFetchOptions` for the client the server creates.                                                                   |
| `apiKey`            | none              | A key or a list of keys, sent as `?key=` or the `x-api-key` header. Strongly recommended when public.                     |
| `allowedHosts`      | any               | Only these sites (and their subdomains).                                                                                  |
| `allowPrivateHosts` | `false`           | Allow links to private, loopback and link-local addresses (home server, lab network, tests). Keep off on a public server. |
| `maxConcurrent`     | `2`               | Parallel heavy requests; extra ones get `429`.                                                                            |
| `cors`              | off               | `true` allows any website to call the API from a browser, a string allows one origin.                                     |
| `actions`           | all               | Restrict which actions are reachable, e.g. `['info', 'links']`.                                                           |
| `onError`           | stderr            | Called with unexpected errors (anything that is not a streamfetch-dl error).                                              |
| `port`, `host`      | `3000`, `0.0.0.0` | `createServer` only.                                                                                                      |

Actions (`GET ?action=...`): `info` (`kind` is `video`, `picture` or `playlist`), `links` (`manifests=1`), `formats`, `raw`, `extract` (`depth`, `items`), `search`
(`q`, `site`, `limit`), `images` (`limit`, `range`), `stream` (`type`, `quality`, `format`) and `sites` (`filter`).

Visiting the API without `action` returns a short help. The server accepts only `http`/`https` links, refuses private and
local addresses, validates every parameter, removes cookies and authorization headers from `formats` and `raw` output,
answers only `GET`, `HEAD` and `OPTIONS`, and stops work when the client disconnects.

Responses are JSON. Success has `"success": true`; errors look like
`{ "success": false, "code": "PRIVATE_VIDEO", "error": "...", "hint": "..." }` with these HTTP statuses:

| Status | Codes                                                                               |
| ------ | ----------------------------------------------------------------------------------- |
| `400`  | `INVALID_URL`, `INVALID_ARGUMENT`, `UNSUPPORTED_URL`, `BAD_REQUEST`                 |
| `401`  | `UNAUTHORIZED` (missing or wrong API key)                                           |
| `403`  | `PRIVATE_VIDEO`, `AGE_RESTRICTED`, `MEMBERS_ONLY`, `AUTH_REQUIRED`, `DRM_PROTECTED` |
| `404`  | `VIDEO_UNAVAILABLE`                                                                 |
| `405`  | `METHOD_NOT_ALLOWED`                                                                |
| `409`  | `FILE_EXISTS`                                                                       |
| `422`  | `LIVE_STREAM`, `NO_SUITABLE_FORMAT`                                                 |
| `429`  | `RATE_LIMITED`, `BUSY` (too many downloads at once; retry after 10 s)               |
| `451`  | `REGION_BLOCKED`                                                                    |
| `503`  | `BOT_CHECK`                                                                         |
| `500`  | anything else (`INTERNAL`)                                                          |

## Custom extraction engine

yt-dlp sits behind one interface. To use another engine, pass `extractor`:

```ts
interface Extractor {
  readonly name: string;
  getVideo(input: string, options?: { signal?: AbortSignal }): Promise<ExtractedVideo>; // { info, raw? }
  getPlaylist(input: string, options?: { signal?; items? }): Promise<PlaylistInfo>;
  resolve?(input: string, options?): Promise<ExtractedTarget>; // optional "video or playlist?" in one call
  search?(query: string, options?): Promise<PlaylistInfo>;
  listSites?(signal?: AbortSignal): Promise<string[]>;
  describe(): Promise<Record<string, string>>;
}
```

Custom engines download through the `direct` engine, so their formats need an `https` `url` (and optional
`httpHeaders`). Selection, ffmpeg processing and the CLI then work unchanged.

## Coming from `@rjdev-x/ytdlp-core`

streamfetch-dl is the same project under a new name. Install the new package and rename:

| Before                               | Now                                            |
| ------------------------------------ | ---------------------------------------------- |
| `npm i @rjdev-x/ytdlp-core`          | `npm i streamfetch-dl`                         |
| `import { YtdlpCore } from '...'`    | `import { StreamFetch } from 'streamfetch-dl'` |
| `YtdlpCoreError`, `isYtdlpCoreError` | `StreamFetchError`, `isStreamFetchError`       |
| `YtdlpCoreOptions`                   | `StreamFetchOptions`                           |
| `ytdlp-core` command                 | `streamfetch-dl` command                       |
| `YTDLP_CORE_*` environment variables | `STREAMFETCH_*`                                |

Everything else (options, methods, error codes) keeps its name. Then, from an even older 1.x line:

### Older: the youtubei.js versions

- `youtubei.js` is gone; downloads and extraction run on yt-dlp. `poTokenProvider` is replaced by a static
  `poToken` plus yt-dlp's PO-token provider plugins; `DEFAULT_CLIENTS`/`clients` now name yt-dlp player clients.
- `MediaFormat.itag` (number) became `id` (string, yt-dlp `format_id`); `QualityOption.itags` is `formatIds`,
  `AudioQualityOption.itag` is `id`. `videoItag`/`audioItag` options still work for numeric ids.
- `Extractor` takes URLs instead of video IDs and returns raw yt-dlp info instead of per-request headers.
- Bare IDs still work, but any supported URL is accepted too. `getInfo` on a playlist throws; use `resolve`.
- `QualityOption.hdr` now has a companion `dynamicRange` (`HDR10`, `HLG`, `DV`, …), and HDR labels read `2160p60 HDR10`.
