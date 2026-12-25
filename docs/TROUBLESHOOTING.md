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

## "No downloadable formats were returned" (`NO_SUITABLE_FORMAT`) / bot says "could not download this link"

yt-dlp found the video (you get its title) but YouTube sent no audio or video formats, only storyboard pictures. The error
now says why, taken from yt-dlp's own warnings (`error.message`, `error.hint`, `error.details.warnings`, and `info.warnings` on
the `VideoInfo`). The usual causes:

- **A login that YouTube only serves through SABR, or whose cookies were rotated.** A logged-in YouTube request only uses the
  `tv_downgraded` and `web` clients, which return nothing for such a login. streamfetch-dl handles this itself: it tries the
  next login (up to 3), then asks without any login, which works for most public videos, reports the logins that came back
  empty to the cookie server and goes login-free for 10 minutes. Older versions did not notice an empty answer and stayed on
  the broken login for as long as the process lived, so one bot could fail while another worked.
- **No JavaScript runtime / unsolved challenge.** YouTube's player challenge needs Node 22+ or Deno; streamfetch-dl hands yt-dlp
  the Node it runs on. If the warning says `No supported JavaScript runtime` or `challenge`, run `streamfetch-dl doctor` on
  that machine, update the engine (`streamfetch-dl engine --update`) and keep the host on Node 22+.
- **A bot check on the server's IP address.** `Sign in to confirm you're not a bot` on a hosting provider's IP (panel hosts,
  VPS, cloud). yt-dlp only prints it as a warning here, so you used to see "This link has no video or audio, only
  pictures" (the same problem, wrongly labelled) and now see the real reason. A login that YouTube trusts helps, and so does
  a proxy (`proxy` option / `--proxy`) with a cleaner IP; see "The site asked to confirm you are not a bot" below.
- **A live stream or premiere that has not started** has no formats yet.

In your own code print `error.message`, `error.hint` and `error.details?.stderr`: a generic "Could not download this link"
hides exactly the line that says what is wrong. A `YTDLP_FAILED` error whose details mention `SIGSEGV` or `exited with code
-11` is the Linux ffmpeg crash described under "ffmpeg crashes on HLS" below: update to the newest streamfetch-dl.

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

## `[PYI-...] Failed to extract ...: decompression resulted in return code -1` (`ENGINE_START_FAILED`, exit 6)

The single-file yt-dlp is a self-unpacking program: every time it starts it writes about 90 MB into the temp folder and
deletes it when it ends. Bot and game panels often give `/tmp` only 100 MB, so one copy fits but two at once do not (a
video and its audio download side by side), and the half-unpacked folders of the failed copies keep the folder full until
the container restarts. Every start after that fails with `[PYI-NNN:ERROR] Failed to extract curl_cffi/_wrapper.abi3.so`
or a similar file.

Since 1.0.4 streamfetch-dl installs yt-dlp's **one-directory build**, which unpacks nothing, so the size of `/tmp` does not
matter and any number of downloads run at once. An older single-file install is replaced automatically (on the next
update check, or right away when it cannot start). Programs that still unpack themselves (gallery-dl, a single-file
yt-dlp you pointed to with `ytdlpPath`) get their own unpack folder per run that is removed afterwards, on the disk next
to the engine cache when the OS temp dir has less than about 300 MB free, and a run that fails to unpack is repeated once
elsewhere. If the error remains, the message names the folder and how much room it has: free some space, or set
`tempDir` (or `STREAMFETCH_TMPDIR`) to a folder on a roomy disk. `streamfetch-dl doctor` shows what is in use. Updating
the engine does not help with this error, but `streamfetch-dl engine --update --force` reinstalls it as the
one-directory build if you want to do it by hand. If you set `STREAMFETCH_YTDLP_LAYOUT=onefile`, remove that.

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
Many picture sites need a login. If your cookie server has one for the site it is used automatically; otherwise pass
`--cookies cookies.txt` (see "Instagram or another site says it wants you signed in" below).

Pinterest pins and Instagram photo posts have no video, so they are saved as pictures (gallery-dl first). Without gallery-dl you
get the one best original picture and a warning; Instagram usually also needs `--cookies cookies.txt`, and for a carousel
gallery-dl is needed to get every slide.

## Instagram (or another site) says it wants you signed in (`AUTH_REQUIRED`)

gallery-dl prints `HttpError: '401 Unauthorized'` for Instagram links (and similar for X, Facebook, Pinterest boards and
others): the site only shows that content to a signed-in account. Give streamfetch-dl a login:

1. **Cookie server (automatic).** Sign in to the site in a private window, export `cookies.txt` (for example with the "Get
   cookies.txt LOCALLY" extension), close the window, and add the file in your cookie server's admin panel. The site is
   detected from the cookies; add several accounts per site to rotate. streamfetch-dl then uses them for every link on that site.
2. **A file.** `streamfetch-dl <link> --cookies cookies.txt`, or in code `cookies: 'cookies.txt'` (videos) /
   `images(url, { cookiesFile: 'cookies.txt' })` (pictures).
3. **Your browser.** `--cookies-from-browser firefox` (or `chrome:Profile 1`), `cookiesFromBrowser: 'firefox'` in code.

Use a spare account: sites sometimes lock accounts that download a lot. If the server has logins for the site and you still
see this error, they were all refused (expired or locked): add fresh ones. `streamfetch-dl <link> -v` shows which source was used.

## ffmpeg not found

Since 1.0.4 streamfetch-dl downloads ffmpeg itself (once, about 30 MB, into the cache folder) when the option,
`STREAMFETCH_FFMPEG_PATH`, `ffmpeg-static` and `PATH` all come up empty, so this error now means that download failed
too (GitHub blocked, read-only cache folder, no build for your CPU) or you turned it off with `ffmpegAutoInstall: false`.
Fix one of those, or use one of the options below. `ffmpeg-static` downloads its binary in an install script. That step
doesn't run when:

- scripts are disabled (`npm i --ignore-scripts`, `ignore-scripts=true` in `.npmrc`, or npm's `allowScripts` policy).
  Fix: `npm rebuild ffmpeg-static`, or `npm install-scripts approve ffmpeg-static` and reinstall.
- GitHub is blocked (corporate proxy, offline CI).
  Fix: set `FFMPEG_BINARIES_URL` to a mirror and reinstall, or point `STREAMFETCH_FFMPEG_PATH` at an ffmpeg you have.
- `node_modules` was copied from another OS or CPU (Docker multi-arch, Electron packaging).
  Fix: run `npm ci` on the target platform. Never copy `node_modules` between operating systems.

On Linux and macOS, streamfetch-dl adds the exec permission to the binary if it is missing. yt-dlp is told which ffmpeg to
use, so HLS and DASH fix-ups use the same binary.

To fetch the binary by hand (for example on Windows after a failed install): `node node_modules/ffmpeg-static/install.js`.
When it is missing, `npm test` skips the tests that need ffmpeg on your machine (CI still fails), so run the command above
before trusting a green result.

## ffmpeg crashes on HLS / `m3u8` streams (Linux)

Symptom: yt-dlp ends with `Postprocessing: libpostproc 58.  1.100 / 58.  1.100`, or ffmpeg "exited with signal SIGSEGV".
The static ffmpeg that ffmpeg-static ships for Linux crashes when it reads MPEG-TS (the format of HLS streams) on
systems whose glibc differs from the one it was built with. streamfetch-dl avoids this by itself: it starts a static ffmpeg
with `GCONV_PATH` pointing at nothing, so the crash does not happen. If you use your own static ffmpeg and still see it,
set `GCONV_PATH=/nonexistent` in the environment, or use a normal (dynamically linked) ffmpeg from your package manager.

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
