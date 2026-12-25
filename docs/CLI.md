# CLI

```bash
npm i -g streamfetch-dl   # or: npx streamfetch-dl …
```

The first run downloads a verified standalone [yt-dlp](https://github.com/yt-dlp/yt-dlp) into streamfetch-dl's cache (see
`streamfetch-dl engine`). Every site yt-dlp supports works with the same flags. Pictures use
[gallery-dl](https://github.com/mikf/gallery-dl), fetched the first time you need it. Both are refreshed automatically once a day.

## Commands

| Invocation                              | Behaviour                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `streamfetch-dl`                        | Interactive wizard: link → video or audio → quality → container/format → folder → extras → download                                         |
| `streamfetch-dl <url>…`                 | Wizard from the quality step onward                                                                                                         |
| `streamfetch-dl <url> -q 1080p -o ./dl` | No prompts. Any selection flag turns the wizard off.                                                                                        |
| `streamfetch-dl <url> --yes`            | No prompts; defaults for anything not given                                                                                                 |
| `streamfetch-dl <url> --list`           | Print qualities, formats (id, protocol, codec, size) and subtitles, then exit                                                               |
| `streamfetch-dl <url> --json`           | Print streamfetch-dl's normalized info as JSON, then exit                                                                                   |
| `streamfetch-dl <url> --raw`            | Print yt-dlp's complete info dict as JSON, then exit                                                                                        |
| `streamfetch-dl <playlist/channel-url>` | Download everything in it (asks once for shared settings)                                                                                   |
| `streamfetch-dl search <words…>`        | Search a site and list results (`-n 10`, `--site youtube\|soundcloud\|niconico\|bilibili\|bandcamp`)                                        |
| `streamfetch-dl sites [filter]`         | List every supported site (`--json` for scripts)                                                                                            |
| `streamfetch-dl images <url>`           | Pictures of a gallery, board, album or profile (`--list`, `--json`, `--range 1-10`, `--limit 20`, `--sleep 1`, `-n <filename format>`)      |
| `streamfetch-dl gif <file-or-url>`      | Video to GIF (`--start`, `--duration` or `--end`, `--fps`, `--width`, `--loop`, `-o`)                                                       |
| `streamfetch-dl frame <file-or-url>`    | One still frame (`--at 1:23`, `--to jpg\|png\|webp\|gif\|bmp`, `--width`, `--quality`)                                                      |
| `streamfetch-dl convert <picture>`      | Convert or resize a picture (`--to`, `--width`, `--quality`)                                                                                |
| `streamfetch-dl links <url>`            | Direct links to every stream, best first (`--manifests`, `--json`)                                                                          |
| `streamfetch-dl tree <url>`             | Structure of a playlist, channel, album or profile (`--depth 0-3`, `--items 1:20`, `--json`)                                                |
| `streamfetch-dl init [dir]`             | Write a ready-to-run example and an API server file into your project (`--force` to overwrite)                                              |
| `streamfetch-dl engine`                 | Show the yt-dlp in use; `--update` fetches the latest release, `--force` reinstalls, `--rollback` goes back, `--gallery` acts on gallery-dl |
| `streamfetch-dl doctor`                 | Environment report for bug reports (`--offline` skips the network checks)                                                                   |

Links that yt-dlp does not know are tried with gallery-dl automatically, so `streamfetch-dl <gallery-url>` saves the
pictures (turn this off with `--no-gallery`). `gif` and `frame` accept a local file or a link; `gif`, `frame` and `convert`
never contact the cookie server unless you pass `--cookies`.

**Cookies.** Without `--cookies`, `--cookies-from-browser` or `--anonymous`, the CLI asks the cookie server for a login of the
site your link is on (YouTube, Instagram, X, Pinterest, ...), so private-ish pictures and videos work without exporting
anything. `images` accepts `--cookies <file>` and `--cookies-from-browser <spec>` too.

Inputs can be page URLs, a bare YouTube video or playlist ID, or yt-dlp search expressions (`ytsearch5:lofi`,
`scsearch3:ambient`). Without a TTY (CI, pipes) the CLI never prompts, and progress is printed as plain lines.
The saved file path goes to stdout (one line per file when you give several links or a playlist); everything else goes to stderr, so `path=$(streamfetch-dl <url> -q 720p)` works.

## Selection

| Flag                                               | Description                                                                                                                            |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `-q, --quality <q>`                                | `best` (default), `worst`, `4320p`/`8k`, `2160p`/`4k`, `1440p`, `1080p`, `720p60`, `1080p120`, `144p`. Falls back downward             |
| `--hdr`                                            | Prefer HDR streams (HDR10, HLG, Dolby Vision)                                                                                          |
| `--strict`                                         | Fail instead of falling back to a lower quality                                                                                        |
| `-a, --audio`                                      | Audio only                                                                                                                             |
| `-f, --format <fmt>`                               | Audio format: `mp3`, `m4a`, `aac`, `opus`, `ogg`, `flac`, `wav`, `original` (implies `--audio`)                                        |
| `-b, --audio-bitrate <rate>`                       | Bitrate when converting, e.g. `128k`, `192k` (default), `320k`                                                                         |
| `-c, --container <c>`                              | `mp4` (default), `mkv`, `webm`                                                                                                         |
| `--allow-transcode`                                | Re-encode instead of switching to mkv when codecs don't fit                                                                            |
| `--format-id-video <id>`, `--format-id-audio <id>` | Exact formats from `--list` (`--itag-video`/`--itag-audio` still work)                                                                 |
| `--lang <code>`                                    | Audio track for multi-language videos, e.g. `en`, `de`                                                                                 |
| `--start <t>`, `--end <t>`                         | Trim, e.g. `90`, `1:30`, `01:02:03.5`                                                                                                  |
| `--subs <langs>`                                   | Subtitles: `en,de`, `en.*` or `all`. Saved as `<name>.<lang>.srt`                                                                      |
| `--auto-subs`, `--subs-mode file\|embed\|both`     | Include machine captions; save as files (default), embed in the video, or both                                                         |
| `-o, --output <dir>`                               | Output folder (default: current folder)                                                                                                |
| `-n, --filename <template>`                        | Default `{title} [{id}]`. Tokens: `{title} {id} {author} {channel} {extractor} {height} {fps} {quality} {formatId} {date} {container}` |
| `--overwrite` / `--skip-existing`                  | When the output exists (default: stop with an error)                                                                                   |
| `--no-embed` / `--no-thumbnail`                    | Don't embed metadata and thumbnail / don't embed the thumbnail only                                                                    |

## Playlists

| Flag                      | Description                                                                    |
| ------------------------- | ------------------------------------------------------------------------------ |
| `--playlist`              | For links with both a video and a playlist, download the playlist              |
| `--playlist-items <spec>` | Only these items, yt-dlp syntax: `1:10`, `1,3,5`, `-5:` (implies `--playlist`) |
| `--concurrency <n>`       | Parallel downloads (default 2, max 16)                                         |

## Access: accounts and network

| Flag                                      | Description                                                                                     |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `--username`, `--password`, `--twofactor` | Account login where the site supports it (`STREAMFETCH_PASSWORD` also works). Never put on argv |
| `--video-password <pw>`                   | Password-protected videos (Vimeo, …)                                                            |
| `--netrc`                                 | Credentials from `~/.netrc`                                                                     |
| `--proxy <url>`                           | HTTP(S) or SOCKS proxy (default: `HTTPS_PROXY` / `HTTP_PROXY`)                                  |
| `--location <cc>`                         | Pretend to be in this country (geo-bypass), e.g. `US`                                           |
| `--impersonate <client>`                  | Browser TLS impersonation for sites that fingerprint clients, e.g. `chrome`                     |
| `--po-token <t>`, `--visitor-data <d>`    | YouTube Proof-of-Origin token (`web.gvs+TOKEN` or bare) and the visitor data it belongs to      |
| `--client <names>`                        | YouTube player clients, comma-separated: `tv`, `web_safari`, `mweb`, `ios`, …                   |
| `--extractor-args <IE:key=val;key=val>`   | Any yt-dlp extractor argument (repeatable)                                                      |

## Engine

| Flag                            | Description                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `--engine auto\|ytdlp\|direct`  | Download path. `auto` = yt-dlp; `direct` uses streamfetch-dl's own ranged HTTP downloader (plain https only) |
| `--native`                      | yt-dlp does the whole download: selection, merge and post-processing                                         |
| `--format-selector <expr>`      | A raw yt-dlp `-f` expression such as `bv*[height<=1080]+ba/b` (implies `--native`)                           |
| `--ytdlp-arg <arg>`             | Pass one raw argument to yt-dlp (repeatable); with `--native` this unlocks SponsorBlock, split chapters, …   |
| `--live`, `--live-from-start`   | Record a live stream (native mode). Without this, live streams are refused                                   |
| `--ytdlp-path <file>`           | Use this yt-dlp binary                                                                                       |
| `--ytdlp-channel <c>`           | `stable` (default), `nightly` or `master`                                                                    |
| `--gallerydl-path <file>`       | Use this gallery-dl binary (pictures)                                                                        |
| `--no-gallery`                  | Never try gallery-dl for links yt-dlp does not support                                                       |
| `--range <spec>`, `--limit <n>` | Pictures only: which ones (`1-10`, `3,5,9-`) and how many                                                    |
| `--no-auto-update`              | Don't refresh the managed yt-dlp and gallery-dl automatically                                                |
| `--js-runtime <name[:path]>`    | JavaScript runtime for YouTube challenges (default: the Node.js running streamfetch-dl)                      |
| `--rate-limit <rate>`           | Cap each download, e.g. `2M`                                                                                 |
| `--fragments <n>`               | Parallel fragments for HLS/DASH (default 4)                                                                  |

## General

| Flag                      | Description                            |
| ------------------------- | -------------------------------------- |
| `-y, --yes`               | Never prompt                           |
| `-v, --verbose`           | Debug logs, yt-dlp output, full errors |
| `--version`, `-h, --help` |                                        |

## Exit codes

| Code | Meaning                                                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------- |
| 0    | Success                                                                                                                    |
| 1    | Other error (file exists, extractor broke, yt-dlp failed, …)                                                               |
| 2    | Invalid arguments or URL                                                                                                   |
| 3    | Unavailable, private, age-restricted, region-blocked, members-only, login required, DRM, unsupported site, live, no format |
| 4    | Network error, rate limit, bot check, or PO token required                                                                 |
| 5    | ffmpeg missing or failed                                                                                                   |
| 6    | yt-dlp (or gallery-dl) missing or could not be installed                                                                   |
| 130  | Cancelled (Ctrl+C)                                                                                                         |

For playlists, the exit code is 0 only when every video succeeded. Otherwise it is the code of the first failure.

## Ctrl+C

The first Ctrl+C cancels: yt-dlp and ffmpeg (and their children) are stopped and temp files are deleted. With `--native`, yt-dlp keeps its own `.part` file so the next run can resume it.
A second Ctrl+C exits immediately.

## Environment variables

| Variable                        | Effect                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------- |
| `STREAMFETCH_YTDLP_PATH`        | Use this yt-dlp instead of the managed copy                                     |
| `STREAMFETCH_GALLERYDL_PATH`    | Use this gallery-dl instead of the managed copy                                 |
| `STREAMFETCH_YTDLP_CHANNEL`     | `stable`, `nightly` or `master`                                                 |
| `STREAMFETCH_COOKIES_URL`       | Cookie server to use (`off` disables it)                                        |
| `STREAMFETCH_FFMPEG_PATH`       | Use this ffmpeg instead of the bundled or downloaded one                        |
| `STREAMFETCH_CACHE_DIR`         | Where yt-dlp and its cache live (default: per-OS cache folder)                  |
| `STREAMFETCH_TMPDIR`            | Temp folder for downloads and self-unpacking engines (`noexec` or tiny `/tmp`)  |
| `STREAMFETCH_YTDLP_LAYOUT`      | `onefile` keeps the single-file yt-dlp instead of the one-directory build       |
| `STREAMFETCH_ENGINE_UNPACK`     | `always` / `never`: override the guess of which engines unpack themselves       |
| `STREAMFETCH_PASSWORD`          | Account password (keeps it out of shell history)                                |
| `FFMPEG_BINARIES_URL`           | Mirror for ffmpeg downloads (ffmpeg-static's install and the built-in fallback) |
| `HTTPS_PROXY` / `HTTP_PROXY`    | Default proxy                                                                   |
| `STREAMFETCH_NO_UPDATE_CHECK=1` | Turn off the daily "newer version available" check                              |
| `NO_COLOR=1`                    | Plain output                                                                    |
