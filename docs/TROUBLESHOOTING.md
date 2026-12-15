# Troubleshooting

Start with `streamfetch-dl doctor`. It checks Node, ffmpeg and its encoders, yt-dlp, the cache and temp folders,
connectivity to YouTube and GitHub, and a live metadata request. Add its output to bug reports. Add `-v` to any
command to see yt-dlp's own output; the raw stderr of a failure is also in `error.details.stderr`.

**Most extraction problems are fixed by a newer yt-dlp**, because sites change constantly:

```bash
streamfetch-dl engine --update              # latest stable
streamfetch-dl <url> --ytdlp-channel nightly   # fixes land here first (also: STREAMFETCH_YTDLP_CHANNEL=nightly)
```

The managed copy refreshes itself once a day, and the previous version is kept: if a new release breaks something,
`streamfetch-dl engine --rollback` goes back. A yt-dlp you point at yourself (`--ytdlp-path`, `STREAMFETCH_YTDLP_PATH`) is
never touched; a `yt-dlp` on `PATH` is used unless it is more than 90 days old.

## "The site asked to confirm you are not a bot" (`BOT_CHECK`, exit 4)

YouTube (and some other sites) refuse requests from many datacenter, cloud, VPN and CI IP addresses. This is a
decision about the IP address, not about streamfetch-dl or yt-dlp. What helps:

1. **Another exit IP.** `--proxy http://user:pass@host:port` (or `socks5://…`) with a residential proxy.
2. **A different network.** Try from your home connection to confirm it is the IP.
3. **A newer yt-dlp.** `streamfetch-dl engine --update`.

## "The site is rate-limiting this network" (`RATE_LIMITED`, exit 4)

The site answered HTTP 429 or an "unusual traffic" page. streamfetch-dl pauses its own extractions for 30 seconds when it
sees this.

- Wait. Limits usually lift within 15–60 minutes, and retrying sooner tends to extend them.
- Download less in parallel: `--concurrency 1`, or `requestPacing: { maxConcurrent: 1, minIntervalMs: 1000 }`.
- Add `--rate-limit 2M` so downloads don't hammer the host.

## HTTP 403 during download / "PO token required" (`NETWORK` / `PO_TOKEN`, exit 4)

Some YouTube clients return stream URLs that are refused with 403 unless a Proof-of-Origin token is attached. yt-dlp
normally picks clients that work; streamfetch-dl re-extracts and resumes if a URL goes stale.

- Update the engine first (see above).
- Choose clients: `--client tv,web_safari` (library: `clients: ['tv', 'web_safari']`).
- Supply a token: `--po-token <token> --visitor-data <visitor data>`. The token must be minted for that visitor data.
  A bare token targets the web client; use `mweb.gvs+TOKEN` to name another. For automatic tokens install one of
  yt-dlp's PO-token provider plugins (see the
  [yt-dlp PO Token Guide](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide)). streamfetch-dl doesn't mint tokens itself.
- YouTube also needs a JavaScript runtime for its signature challenges. streamfetch-dl passes the Node.js it runs on
  (`--js-runtime` to change it). If you installed yt-dlp yourself from pip, `--remote-components ejs:github` may be needed.

## "Unsupported URL" (`UNSUPPORTED_URL`, exit 3)

No extractor matches the link. `streamfetch-dl sites <name>` shows whether the site is supported. If it is, update yt-dlp;
if it is a normal web page with an embedded video, the generic extractor tries it, and pages that hide their media
behind scripts need the site-specific extractor. Some sites also need `--impersonate chrome`. For picture sites (galleries,
boards, photo posts), streamfetch-dl falls back to gallery-dl by itself; if you see this error after that, neither engine knows
the link. `--no-gallery` turns the fallback off.

## "Login required" / "password" (`AUTH_REQUIRED`, exit 3)

Use an account (`--username`, `--password`, `--twofactor`, `--netrc`), or `--video-password` for
password-protected videos.
Credentials travel through a private temporary file, never the command line.

## Panels and serverless: yt-dlp won't start

The standalone yt-dlp unpacks itself into the temp folder when it starts. On hosts that mount `/tmp` as `noexec`
that fails: set `STREAMFETCH_TMPDIR` to a writable folder you can execute from (for example `./tmp`). On read-only
filesystems (Vercel, Lambda) streamfetch-dl uses `/tmp/streamfetch-dl-cache` automatically; set `STREAMFETCH_CACHE_DIR` to choose another.

## yt-dlp missing or won't run (`YTDLP_NOT_FOUND`, exit 6)

streamfetch-dl installs a standalone yt-dlp from `github.com/yt-dlp/yt-dlp` on first use and checks its SHA-256. This fails
when GitHub is blocked, the cache folder is read-only, or the platform has no standalone build (it needs Python
there). Fixes: install yt-dlp yourself and put it on `PATH`, set `STREAMFETCH_YTDLP_PATH`, route traffic with `--proxy`, or
set `cacheDir` to a writable path. On serverless hosts run `npx streamfetch-dl engine` at build time and point
`STREAMFETCH_YTDLP_PATH` at the installed binary.

## Pictures: gallery-dl missing or won't run (`GALLERYDL_NOT_FOUND`, exit 6)

gallery-dl is downloaded from `codeberg.org/mikf/gallery-dl` the first time pictures are needed. Its standalone builds exist
for **Windows and Linux x64 only**. On macOS or ARM machines install it yourself (`pip install gallery-dl`) and use
`--gallerydl-path <file>`, `gallerydlPath` or `STREAMFETCH_GALLERYDL_PATH`. gallery-dl publishes no checksum file, so
streamfetch-dl records a hash of what it downloaded and test-runs the binary before using it. Video and audio never need it.
Many picture sites need a login: pass `--cookies cookies.txt`.

## ffmpeg not found

`ffmpeg-static` downloads its binary in an install script. That step doesn't run when:

- scripts are disabled (`npm i --ignore-scripts`, `ignore-scripts=true` in `.npmrc`, or npm's `allowScripts` policy).
  Fix: `npm rebuild ffmpeg-static`, or `npm install-scripts approve ffmpeg-static` and reinstall.
- GitHub is blocked (corporate proxy, offline CI).
  Fix: set `FFMPEG_BINARIES_URL` to a mirror and reinstall, or point `STREAMFETCH_FFMPEG_PATH` at an ffmpeg you have.
- `node_modules` was copied from another OS or CPU (Docker multi-arch, Electron packaging).
  Fix: run `npm ci` on the target platform. Never copy `node_modules` between operating systems.

On Linux and macOS, streamfetch-dl adds the exec permission to the binary if it is missing. yt-dlp is told which ffmpeg to
use, so HLS and DASH fix-ups use the same binary.

## "Cannot encode mp3 (libmp3lame missing)"

Some ffmpeg builds lack an encoder. streamfetch-dl then saves m4a instead and prints a warning.
To get mp3, use a full ffmpeg build through `STREAMFETCH_FFMPEG_PATH`. `streamfetch-dl doctor` lists the missing encoders.

## "Saving as mkv instead"

The best stream at the quality you chose uses a codec that mp4 can't hold without re-encoding (VP9, Opus, …).
Your options: accept mkv; choose a quality that has H.264, HEVC or AV1; use `-c webm`; or use `--allow-transcode` (slow).

## "This source does not report resolutions"

Many small sites don't tell yt-dlp the video size. streamfetch-dl then downloads the best stream the site offers and
ignores `--quality`. Use `--list` to see what there is, or `--format-selector` for full control.

## Age-restricted, private, members-only (exit 3)

These need an account that is allowed to watch the video (`--username` / `--password`). streamfetch-dl never bypasses
access controls.

## Region-blocked

Use `--proxy` with an address in a region where the video is available, or try `--location US` for sites that
trust `X-Forwarded-For`.

## Live streams and premieres

Live streams are refused by default. Record one with `--live` (or `--live-from-start`), which runs yt-dlp in native
mode; stop with Ctrl+C. Premieres that haven't started raise `LIVE_STREAM` until they begin. Recording relies on
yt-dlp's live support and isn't covered by streamfetch-dl's automated tests.

## DRM-protected video (`DRM_PROTECTED`, exit 3)

Streams encrypted with Widevine, FairPlay or PlayReady (many movie and TV services) cannot be downloaded. streamfetch-dl
drops those formats and never tries to defeat DRM.

## Playlists starting with `RD` (mixes)

Mixes are generated for each viewer and can't be listed fully. Download the individual videos instead.

## The download stalls or is slow

yt-dlp retries stalled connections (`-v` shows each retry). For HLS/DASH raise `--fragments 8`. Persistent slowness
usually means the site is throttling your IP; a different network or a proxy helps.
