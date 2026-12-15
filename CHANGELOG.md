# Changelog

All notable changes to streamfetch-dl. This project follows [semantic versioning](https://semver.org). Releases made by the
automatic workflow list the engine versions they were tested with.

## Unreleased

## 1.0.0 - 2026-12-14

**First release as `streamfetch-dl`.** It continues the work of `@rjdev-x/ytdlp-core` (see "Earlier history" below) with a
new name, a second engine for pictures, a docs website and fully automatic releases.

### Added

- **Automatic engine updates.** yt-dlp and gallery-dl are checked daily, verified (SHA-256 for yt-dlp), test-run on your
  machine before they replace the working copy, and the previous version is kept. `streamfetch-dl engine --rollback`
  (or `rollbackEngine()`) goes back with one command.
- **Pictures with gallery-dl.** `images()`, `downloadImages()`, `downloadAny()` and the `images` command. Links that
  yt-dlp does not know fall back to gallery-dl automatically (disable with `--no-gallery`). gallery-dl is downloaded on
  first use; standalone builds exist for Windows and Linux x64 only, elsewhere pass `gallerydlPath`.
- **ffmpeg tools:** `makeGif`, `extractFrame`, `convertImage` and the `gif`, `frame` and `convert` commands.
- **`getLinks()` / `streamfetch-dl links`:** direct links sorted into picture+sound, picture only, sound only and
  pictures, with expiry information. Cookies and authorization headers are never included.
- **`extract()` / `streamfetch-dl tree`:** the inner structure of playlists, channels, albums and profiles, opened level by level.
- **`streamfetch-dl/server`:** a ready HTTP API (`createHandler`, `createServer`) with input validation, private-address
  blocking, host allow-list, concurrency limit and optional API key.
- **`streamfetch-dl init`:** writes a working example and an API server file into your project.
- Docs website (GitHub Pages), animated README banner and demo, 40+ npm keywords.
- Release automation: a nightly workflow checks for new yt-dlp/gallery-dl releases, runs the full test suite with them
  and publishes to npm with provenance (trusted publishing) only when everything passes.

### Fixed

- The flags `--image`, `--all-formats`, `--format-ids`, `--thumbnails` and `--all-thumbnails` were documented and
  implemented but never declared in the command parser, so the CLI rejected them as unknown options.

### Changed

- Renamed from `@rjdev-x/ytdlp-core`: the package, the `StreamFetch` class, `isStreamFetchError` and the
  `STREAMFETCH_*` environment variables.
- Changesets removed; versions are bumped by the release workflow.

### Cookie server

- Without a `cookies` option, YouTube sessions are fetched from a cookie server (`cookiesUrl`, `cookiesApiKey`,
  `STREAMFETCH_COOKIES_URL`), cached for five minutes, rotated when refused and reported back to the server. The bundled
  sessions remain the fallback when the server is unreachable. `--anonymous` turns all of it off.

## Earlier history (`@rjdev-x/ytdlp-core`)

The entries below are from before the rename.

### 2.0.0 - 2026-11-29

**streamfetch-dl now runs on yt-dlp instead of youtubei.js.** Every site yt-dlp supports (about 1,800) works with the same
API and flags, and YouTube fixes arrive with yt-dlp releases instead of a streamfetch-dl release.

#### Added

- yt-dlp engine: a verified standalone binary is installed on first use, kept fresh (weekly by default), and can be
  pinned (`ytdlpPath`, `STREAMFETCH_YTDLP_PATH`) or moved to `nightly`/`master`. `streamfetch-dl engine [--update]`.
- Every quality: 144p up to 8K (4320p), 24/25/30/48/50/60/120 fps, HDR10 / HLG / Dolby Vision (`dynamicRange`), HEVC
  and VP8 alongside H.264, VP9 and AV1; muxed and video-only streams compete on resolution.
- Any site: page URLs, search expressions (`ytsearch5:`, `scsearch:`), channels, albums and user pages.
  New `streamfetch-dl search`, `streamfetch-dl sites`, `resolve()`, `search()`, `sites()`, `getRawInfo()`.
- HLS, DASH and other fragmented protocols through yt-dlp; sources without resolution or codec info; audio-only sources.
- Subtitles (`--subs`, `--auto-subs`, `--subs-mode file|embed|both`), `aac` and `ogg` audio, HEVC `hvc1` tagging in mp4.
- Accounts and access: `--username/--password/--twofactor` (via a private config file, never argv), `--netrc`,
  `--video-password`, `--impersonate`, `--location`, SOCKS proxies, `--extractor-args`.
- `--native` / `formatSelector` / `--ytdlp-arg`: hand a whole download to yt-dlp and use any of its features
  (SponsorBlock, split chapters, sections, live streams with `--live`).
- Hosting robustness: read-only filesystems fall back to a temp cache dir; `STREAMFETCH_TMPDIR` / `STREAMFETCH_CACHE_DIR`.
- `close()` / `Symbol.asyncDispose` remove temporary files.

- GIFs and pictures: links that serve an image file are saved as served (`type: 'image'`, automatic for image-only links);
  `MediaFormat.kind` can be `'image'`.
- `downloadFormats()` / `--all-formats` / `--format-ids`: every format (or chosen ones) as separate original files.
- `downloadThumbnails()` / `--thumbnails` / `--all-thumbnails`.
- One-command setup: `npm install` builds the project and downloads the yt-dlp engine; `npm start` runs streamfetch-dl;
  `npm run setup` repeats it. VS Code tasks and an F5 launch configuration are included.
- New docs: `docs/INSTALL.md` (every platform) and `docs/GUIDE.md` (projects and bots).

#### Changed (breaking)

- `MediaFormat.itag` → `id` (yt-dlp `format_id`); `QualityOption.itags` → `formatIds`; `AudioQualityOption.itag` → `id`.
  `videoItag`/`audioItag`/`--itag-*` remain as aliases for numeric ids.
- `Extractor` takes URLs and returns raw yt-dlp info; `poTokenProvider` and the InnerTube client list are gone
  (`poToken`/`visitorData`/`clients` map to yt-dlp's YouTube extractor arguments).
- `getInfo()` rejects playlist links; use `resolve()`.
- HDR labels name the transfer function (`2160p60 HDR10`).

#### Removed

- The `youtubei.js` dependency and its client, player, PO-token and playability code.

### 1.1.0 - 2026-10-25

- Add default playback sessions.
- Restore TV and WEB_EMBEDDED playback clients and fill missing TV metadata from WEB.
- Wait for required prerolls and preserve playback timing when refreshing stream URLs.
- Fix proxy requests that receive native Node.js `Request` objects.
- Minify distributed JavaScript while preserving public error names.
- Shorten documentation and code comments.

### 1.0.1 - 2026-10-25

- Normalize the CLI executable path in the npm package metadata.

### 1.0.0 - 2026-10-25

- Initial release: library (`StreamFetch`) and CLI (`streamfetch-dl`).
- Quality detection from real availability; `best` / `worst` / `NNNp[fps]` selectors with nearest-lower fallback.
- Video+audio merging by stream copy with codec ↔ container matching (mp4 → mkv switch, optional transcode).
- Audio to mp3 / m4a / opus / flac / wav / original; trimming; metadata, chapters and cover art.
- Chunked ranged downloads with retry, backoff, stall detection, URL refresh on 403, resume and cancellation.
- Bundled ffmpeg via ffmpeg-static with resolution chain and clear errors.
- Interactive wizard, scriptable flags, `--list`, `--json`, playlists with concurrency, `doctor`.
- ESM + CommonJS + TypeScript declarations.
- Extraction hardening: YouTube-issued visitor sessions (never cached), VISIONOS-first client order, fresh
  session after bot checks, one retry per client on network blips, 30 s request deadlines, throttled
  (unsolved `n`) URLs used only as a last resort, client switch + resume when a stream is refused (403),
  expired URLs refreshed before downloading.
- Request pacing (shared governor: 2 in flight, 300 ms apart, instance-wide pause on 429/Retry-After), extraction
  cache reused across getInfo/download/retries, session renewals capped at one a minute, `RATE_LIMITED` error.
- Audio sources ranked by codec efficiency (Opus preferred over AAC of similar bitrate).
