# Install guide

streamfetch-dl needs **Node.js 22.12 or newer**. Everything else (yt-dlp, ffmpeg) is downloaded for you.

Quick check of what you already have:

```bash
node --version     # must print v22.12.0 or higher
npm --version
```

If `node` is missing or older, follow the section for your system below. After installing Node.js, the steps are
the same everywhere:

```bash
npm install -g streamfetch-dl     # installs the "streamfetch-dl" command
streamfetch-dl --version
streamfetch-dl doctor             # checks Node, ffmpeg, yt-dlp, folders and network
```

No admin rights? Skip the global install and run it on demand: `npx streamfetch-dl <link>`.

---

## Windows (PowerShell or Command Prompt)

1. Open **PowerShell** (Start menu, type `powershell`).
2. Install Node.js (LTS):
   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```
   No `winget`? Download the **LTS** installer from <https://nodejs.org> and run it (keep "Add to PATH" ticked).
3. **Close the window and open a new one** (this loads the new PATH), then:
   ```powershell
   node --version
   npm install -g streamfetch-dl
   streamfetch-dl doctor
   ```

Windows problems:

| Message                                                        | Fix                                                                                                                                                       |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'node' is not recognized`                                     | Close and reopen the terminal. Still failing: reinstall Node.js and tick "Add to PATH".                                                                   |
| `npm.ps1 cannot be loaded because running scripts is disabled` | PowerShell: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` (answer `Y`), or use **Command Prompt** instead.                                        |
| Windows Defender / SmartScreen warns about `yt-dlp.exe`        | It is the official yt-dlp build, checked against its published SHA-256 before use. Allow it, or install yt-dlp yourself and set `STREAMFETCH_YTDLP_PATH`. |
| Very long paths fail                                           | Save to a short folder such as `C:\dl`, or enable long paths in Windows.                                                                                  |

Handy: in PowerShell use quotes around links that contain `&`: `streamfetch-dl "https://www.youtube.com/watch?v=abc&list=xyz"`.

## macOS (Terminal)

1. Open **Terminal**.
2. With Homebrew (<https://brew.sh>):
   ```bash
   brew install node
   ```
   Or download the **LTS** `.pkg` from <https://nodejs.org>.
3. Then:
   ```bash
   node --version
   npm install -g streamfetch-dl
   streamfetch-dl doctor
   ```

Works on Apple Silicon (M1/M2/M3/M4) and Intel Macs. If `npm install -g` says `EACCES`, use nvm (below) instead of `sudo`.

## Ubuntu / Debian / Linux Mint / Pop!_OS

Option A: NodeSource (system-wide):

```bash
sudo apt-get update
sudo apt-get install -y curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version
sudo npm install -g streamfetch-dl
streamfetch-dl doctor
```

Option B: nvm (no `sudo`, easiest to update):

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
# close and reopen the terminal, then:
nvm install 22
npm install -g streamfetch-dl
streamfetch-dl doctor
```

The default Ubuntu/Debian package `nodejs` is often too old. Always check `node --version`.

## Fedora / RHEL / Rocky / AlmaLinux

```bash
sudo dnf install -y nodejs npm       # check the version; if it is below 22.12 use nvm (see Ubuntu, option B)
npm install -g streamfetch-dl
```

## Arch / Manjaro

```bash
sudo pacman -S nodejs npm
npm install -g streamfetch-dl
```

## Alpine Linux (and Docker `node:alpine`)

```bash
apk add --no-cache nodejs npm        # needs Node 22+; on older Alpine use the node:22-alpine image
npm install -g streamfetch-dl
```

streamfetch-dl automatically picks the musl build of yt-dlp on Alpine.

## Raspberry Pi and other ARM boards

Use a **64-bit** OS (Raspberry Pi OS 64-bit, Ubuntu for ARM), then follow the Ubuntu/Debian steps. 32-bit ARMv7 also
works, but is slower. Downloads and merges use little memory; plan for at least 1 GB free RAM for 4K.

## Windows Subsystem for Linux (WSL)

Open your Ubuntu terminal and follow the **Ubuntu** steps. Save files to the Linux home (`~/downloads`) for speed; to reach
them from Windows open `\\wsl$\Ubuntu\home\<you>\downloads`.

## Docker

```dockerfile
FROM node:22-slim
WORKDIR /app
RUN npm install -g streamfetch-dl
ENV STREAMFETCH_CACHE_DIR=/cache
VOLUME ["/cache", "/downloads"]
ENTRYPOINT ["streamfetch-dl", "-o", "/downloads"]
```

```bash
docker build -t streamfetch-dl .
docker run --rm -v "$PWD/downloads:/downloads" -v streamfetch-dl-cache:/cache streamfetch-dl https://youtu.be/aqz-KE-bpKQ
```

The `/cache` volume keeps yt-dlp so it is not downloaded again on every run.

## Use it inside a project or bot

```bash
cd my-bot
npm install streamfetch-dl
```

```js
import { StreamFetch } from 'streamfetch-dl'; // or: const { StreamFetch } = require('streamfetch-dl');
```

Full examples (Discord, Telegram, WhatsApp, Express): [Project and bot guide](./GUIDE.md).

## Work on the source code (VS Code)

```bash
git clone <your repo>   # or unzip the project
cd streamfetch-dl-main
npm install             # installs packages, builds the project and downloads the yt-dlp engine
npm start               # interactive streamfetch-dl. With a link: npm start -- <link> -q 720p
```

In VS Code: open the folder, press **F5** (runs setup, then starts streamfetch-dl in the terminal), or **Terminal > Run Task**
and pick "streamfetch-dl: start". `npm run setup` repeats the setup at any time. `npm test` runs the tests.

## Updating and removing

```bash
npm update -g streamfetch-dl          # update the command
streamfetch-dl engine --update        # update yt-dlp now (it also updates itself daily)
streamfetch-dl engine --gallery --update   # the same for gallery-dl (pictures)
streamfetch-dl engine --rollback      # go back if a new yt-dlp misbehaves
npm uninstall -g streamfetch-dl       # remove
```

yt-dlp and gallery-dl live in streamfetch-dl's cache folder (`streamfetch-dl engine` prints the path). Delete that folder to remove them.

## Behind a company proxy, or with no GitHub access

| Situation                              | What to do                                                                                                            |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Corporate proxy                        | Set `HTTPS_PROXY=http://host:port` before running `npm install` and `streamfetch-dl`.                                 |
| `github.com` blocked                   | Install yt-dlp yourself (it is a single file), then `STREAMFETCH_YTDLP_PATH=/path/to/yt-dlp`.                         |
| `codeberg.org` blocked (pictures)      | Install gallery-dl yourself, then `STREAMFETCH_GALLERYDL_PATH=/path/to/gallery-dl`.                                   |
| ffmpeg download blocked during install | Install ffmpeg with your package manager and set `STREAMFETCH_FFMPEG_PATH`, or set `FFMPEG_BINARIES_URL` to a mirror. |
| `/tmp` is mounted noexec               | `STREAMFETCH_TMPDIR=./tmp` (any folder you can write to and run programs from).                                       |

## Which systems work?

| System                                 | Works                                                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Windows 10/11 (x64, ARM64)             | Yes                                                                                                 |
| macOS (Intel and Apple Silicon)        | Yes                                                                                                 |
| Linux x64 and ARM64 (glibc and Alpine) | Yes                                                                                                 |
| Linux ARMv7 (32-bit)                   | Yes (slower)                                                                                        |
| Docker, WSL, GitHub Actions, VPS       | Yes                                                                                                 |
| Pterodactyl / Node panels              | Yes (see TROUBLESHOOTING)                                                                           |
| Vercel / serverless                    | Installs; poor fit for big downloads                                                                |
| Termux on plain Android, FreeBSD       | Not directly (no standalone yt-dlp build; install yt-dlp yourself and set `STREAMFETCH_YTDLP_PATH`) |
| Browser, Cloudflare Workers, Edge      | No                                                                                                  |

Pictures (gallery-dl) have a ready-made build for Windows and Linux x64. On macOS and ARM, install gallery-dl yourself
(`pip install gallery-dl`) and set `STREAMFETCH_GALLERYDL_PATH`; video and audio work everywhere above.
