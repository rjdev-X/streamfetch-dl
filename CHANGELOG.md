# Changelog

All notable changes to streamfetch-dl. This project follows [semantic versioning](https://semver.org). Releases made by the
automatic workflow list the engine versions they were tested with.

## Unreleased

## 1.0.4 - 2026-12-25

### Fixed

- **`[PYI-...] Failed to extract ...: decompression resulted in return code -1` on bot and game panels.** The single-file
  yt-dlp / gallery-dl unpack about 90 MB into the temp folder every time they start. Panels often give `/tmp` only 100 MB:
  one copy fits, but a video and its audio download run two at once, both fail, and the half-unpacked folders they leave
  keep `/tmp` full, so every later start failed too until the container was restarted (the old hint "update the engine"
  was wrong for this). Now:
  - **yt-dlp is installed as its one-directory build by default** (`yt-dlp_linux.zip`, `_musllinux`, `_aarch64`,
    `_armv7l`, `_macos`, `_win`, `_win_arm64`, `_win_x86`). It unpacks nothing when it starts, so `/tmp` size no longer
    matters, it starts about 40% faster, and any number of downloads can run at once. The zip is verified against the
    release's `SHA2-256SUMS`, unpacked by a small built-in extractor, test-run, and only then swapped in. Updates and
    rollback work as before (`prev-yt-dlp-app/` is the backup). If the zip cannot be used (not published, damaged, does
    not run) the single-file build is installed as before, and the zip is tried again after a week.
  - An existing single-file install moves to the one-directory build at the next update check, or immediately when it
    cannot unpack in the temp folder. `STREAMFETCH_YTDLP_LAYOUT=onefile` keeps the single file.
  - Programs that still unpack themselves (gallery-dl, a single-file yt-dlp you point to) get their own unpack folder per
    run, deleted when the run ends (also after a kill or an abort); folders of crashed processes are swept once per
    process. The folder is made in the OS temp dir only when that has room, otherwise next to the engine cache
    (`<cacheDir>/tmp`); `tempDir` / `STREAMFETCH_TMPDIR` choose one yourself. Those runs wait for each other only when the
    free space would not fit another copy; there is no fixed limit on how many run at once.
  - a run that still fails to unpack is cleaned up and repeated once somewhere else; if it keeps failing you get the new
    `EngineStartError` (`ENGINE_START_FAILED`, exit code 6, HTTP 503) that names the folder and how much room it has,
    instead of a confusing yt-dlp error. The version self-test no longer mistakes this for a broken engine;
  - the pieces of a download (video and audio before they are merged) and the server's and `frame`'s working folders use
    the same roomy folder, so a long video no longer fills a small RAM disk;
  - `streamfetch-dl doctor` shows whether the engine needs an unpack folder and how much room it has.
- Cancelling a yt-dlp run now returns after the process is gone and its folder is deleted.
- **CI:** macOS runners (often unavailable on GitHub) no longer fail the whole run, jobs have timeouts, and Dependabot no
  longer proposes TypeScript 6.1 or newer, which `typescript-eslint` cannot install yet.

### Added

- **ffmpeg downloads itself when nothing else is found.** After the option, `STREAMFETCH_FFMPEG_PATH`, the optional
  `ffmpeg-static` package and `PATH`, streamfetch-dl fetches the same static build into `<cacheDir>/bin` once (about 30 MB,
  SHA-256 pinned, test-run before use). So `npm install --omit=optional`, blocked install scripts and a missing system
  ffmpeg no longer break video merging. Turn it off with `ffmpegAutoInstall: false`; `FFMPEG_BINARIES_URL` selects a mirror.
- `STREAMFETCH_ENGINE_UNPACK=always|never` overrides the guess of which engines unpack themselves.
- `docs/ARCHITECTURE.md`: a map of the source for people who want to read or extend the code.

## 1.0.3 - 2026-12-23

### Fixed

- **yt-dlp's own reasons now reach you as typed errors.** With `--ignore-no-formats-error` yt-dlp turns "Sign in to confirm
  you're not a bot", private, age-restricted, members-only, region-blocked, DRM-protected and unavailable videos into
  warnings plus an empty format list, so the specific errors never fired. `selectFor` now reads those warnings and throws
  `BotCheckError`, `PrivateVideoError`, `AgeRestrictedError`, `MembersOnlyError`, `RegionBlockedError`, `DrmProtectedError`,
  `PoTokenError`, `AuthRequiredError` or `VideoUnavailableError` (the raw warnings are in `details.warnings`).
- **One bad link no longer sinks a batch.** `downloadMany()` and the CLI with several links resolve each link on its own: an
  unreadable link becomes a failed item (`{ ok: false, error }`) and the rest still download. The CLI reports each failed
  link and exits with the first one's code.
- **Command line:** numeric-looking text options (`--password 0123`, `--filename 2024`, `--video-password 1e3`) keep their
  exact text instead of being turned into numbers; values that start with a dash work (`--ytdlp-arg --no-mtime`,
  `--loop -1`); `links` and `tree` no longer list `-o` / `--overwrite`, which they never used; `--quality` of `frame` and
  `convert` (1-100) is no longer also read as a video quality, which broke `--quality 90`.
- **`streamfetch-dl convert` and `frame`:** `-o some-folder/` writes into that folder, `-o` without an extension is a folder,
  `--overwrite` can rewrite the input in place, a failed run leaves no half-written file, and a gif or frame that starts
  after the end of the clip says so plainly instead of printing an ffmpeg exit code.
- **The HTTP server's address check** also refuses disguised loopback and private addresses (`::ffff:127.0.0.1`, `[::]`,
  `0177.0.0.1`, NAT64, 6to4, `localhost.`, `*.localhost`, `*.internal`, single-word intranet names, carrier-grade NAT,
  multicast). New option `allowPrivateHosts: true` for home servers and tests. It does not resolve DNS, so a public name that
  points at a private address is still allowed: put the server behind a firewall that blocks private ranges if that matters.
- **Server responses:** `405` carries an `Allow` header, `stream` rejects a `type` other than `audio` / `video` with `400`,
  streams are served with the right `Content-Type` (`audio/mpeg`, `audio/ogg`, `audio/flac`, ...), network and extractor
  failures answer `502`.
- **`proxy` now covers everything:** downloading and updating yt-dlp and gallery-dl themselves goes through the proxy you set,
  not only the media requests.
- **Arguments are checked up front** with a plain message: `type`, `container`, `audioFormat`, `audioBitrate`, `engine`,
  `subtitles.mode`, an empty `filename`, a non-string link, `file://` and `ftp://` links, and an output folder that cannot be
  written (checked before any network work, not after the download).
- **Stream cancellation** (`AbortSignal`) now ends with `ABORTED` instead of a generic download error.
- **Usage mistakes in extra arguments** (`ytdlpArgs` / `--ytdlp-arg` with a flag yt-dlp does not know) are reported as an
  invalid argument, not as "unsupported URL" or a rate limit.
- **`filename` templates** no longer end up as `video.mp4.mp4` when the template already ends with the extension.
- The CLI prints the saved path of every file in a batch to stdout; `images` says "Nothing new: N pictures already in ..." when
  everything was downloaded before, and `links` hints at `--manifests` when a link only holds playlists.
- A native download that is cancelled keeps its `.part` file (so it can resume); this is now documented.

## 1.0.2 - 2026-12-21

### Fixed

- **A YouTube video with no formats is no longer reported as "only pictures".** When every YouTube player client fails (the
  "Sign in to confirm you're not a bot" wall, a login wall) yt-dlp answers with a title and a thumbnail but no formats and
  no duration, and streamfetch-dl took that for a Pinterest-style picture post: bots printed "This link has no video or
  audio, only pictures" with a hint about `downloadAny()`, hiding the real reason. YouTube videos are never picture posts
  now, `downloadAny()` no longer tries gallery-dl on them, and the error carries yt-dlp's own reason. A bot check gets its
  own explanation (YouTube distrusts the server's IP address; a login or a proxy helps).

## 1.0.1 - 2026-12-21

### Added

- **Automatic cookies for every site.** The cookie server can now hold logins for any site (Instagram, X, Facebook, TikTok,
  Pinterest, Reddit, Twitch, Bilibili, Pixiv, LinkedIn or any other domain), several accounts each. streamfetch-dl asks the
  server which sites it has logins for (`GET /api/sites`), matches the link's host, fetches that site's logins
  (`GET /api/sessions?site=<id>`) and hands them to yt-dlp (`--cookies`) or gallery-dl (`--cookies`). A refused login
  (bot check, login or age wall, HTTP 401) is reported to the server and the next login of that site is tried. Only the
  site's name is sent to the server, never the link. Your own `cookies`, `cookiesFromBrowser`, `cookiesFile`,
  `--anonymous` or `cookiesUrl: false` switch it off; servers from before this release keep working (YouTube only).
- gallery-dl: `cookiesFromBrowser` option and `--cookies-from-browser` for `streamfetch-dl images`.

### Fixed

- The chunked downloader checks the clock again when its timer fires a millisecond before a `playableAt` preroll time has passed, so the first request can no longer go out a hair too early and earn a 403.
- **YouTube answering with a video but no formats is recovered from.** With a logged-in session YouTube only uses clients that
  need a solved player challenge, and an account in YouTube's SABR-only experiment (or with rotated cookies) gets no formats at
  all. That is no error, so the session was never rotated and a long-running bot stayed on the broken login, failing every
  download with "No downloadable formats were returned" while a fresh process (a serverless cold start) picked another login
  and worked. streamfetch-dl now tries the next logins (up to 3), then a request without any login, reports the empty logins
  to the cookie server (unless the warnings blame this machine) and goes login-free for 10 minutes.
- **"No downloadable formats" says why.** `NoSuitableFormatError` and the new `VideoInfo.warnings` carry yt-dlp's warnings (no
  JavaScript runtime, unsolved challenge, SABR-only login, PO token) with a matching hint instead of a generic one.
- **gallery-dl login errors are explained.** Instagram's `401 Unauthorized` (and other login walls) used to surface as a
  generic engine error with the hint "update the engine". They are now `AuthRequiredError`s that say the site wants a
  signed-in account and how to provide cookies.
- **Another site's login wall no longer burns your YouTube sessions.** When a non-YouTube link was refused (a private
  Vimeo video, say), streamfetch-dl rotated the built-in YouTube sessions and reported them to the cookie server as
  refused, which could get working sessions disabled. Built-in sessions are now only rotated and reported for YouTube links
  (your own `cookies` list still rotates for any site).
- **HLS / m3u8 downloads crashed on Linux.** The static ffmpeg that ffmpeg-static ships for Linux dies with a segmentation
  fault when it reads MPEG-TS (every HLS stream) on current Ubuntu and Debian, because its iconv loads the host's gconv
  modules. yt-dlp reported it as `Postprocessing: libpostproc 58.  1.100 / 58.  1.100`. streamfetch-dl now starts any
  statically linked ffmpeg on Linux with `GCONV_PATH` pointing at nothing (also for the ffmpeg yt-dlp starts), which
  avoids the crash. This also fixes the failing Linux jobs in CI. A new test reads MPEG-TS through the bundled ffmpeg.
- Tests that need the bundled ffmpeg are skipped (not failed) on a machine where its download step never ran; CI still fails.
- The nightly Canary workflow ran against YouTube from GitHub's datacenter addresses, which YouTube bot-checks, and its
  issue-opening step had a syntax error. It now runs by hand only. Dependabot checks npm weekly instead of daily.
- **Photo posts now download.** Pinterest pins (including `pin.it` short links) and Instagram photo and carousel posts
  (including `instagram.com/share/...` links) have no video, so yt-dlp answers "success, no formats" or "this is a
  playlist". Before, the command line offered "Video" and stopped, `getLinks()` returned empty lists and the HTTP API
  refused the link. Such links are now recognised as pictures (`VideoInfo.pictureOnly`, `PlaylistInfo.hasPictures`) and
  saved with gallery-dl. When gallery-dl is not available for the link (for example on macOS or ARM), the best
  original picture yt-dlp found is saved instead (`source: 'thumbnail'` in the result, with a warning on the command line).
- `download()` on a picture-only link now says so and points to `downloadAny()` / `downloadImages()` instead of failing
  with a generic "no formats" error.
- `getLinks().images` now also lists thumbnails and other pictures the site offers, and sets `pictureOnly: true` when the
  page holds nothing else.
- HTTP API: `?action=info` answers for playlists and picture posts too (`kind: 'video' | 'picture' | 'playlist'`) instead of
  rejecting them, and `?action=images` falls back to the picture yt-dlp found.
- The playlist error now names `downloadAny()` / `images()` as ways to handle picture carousels.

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
