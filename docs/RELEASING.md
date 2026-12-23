# Releasing: automatic publishing to npm

This repository publishes itself. You set it up once (about ten minutes), and after that:

- **Every night** a workflow looks for a new [yt-dlp](https://github.com/yt-dlp/yt-dlp) or
  [gallery-dl](https://github.com/mikf/gallery-dl) release. When there is one it runs the whole test suite against the new
  version, bumps the patch version, updates the changelog, publishes to npm and creates a GitHub release.
- **Whenever you want** you run the same workflow by hand to ship your own changes (patch, minor or major).
- If the new engine version breaks a test, **nothing is published** and an issue labelled `auto-update` is opened (or
  commented on) so you see it.

Users of the package do not have to wait for any of this: the installed package refreshes yt-dlp and gallery-dl on the
user's machine by itself. The nightly release only keeps the version that is tested and pinned in `engines.json` current.

## One-time setup

### 1. Create the repository and push the code

Create `rjdev-X/streamfetch-dl` on GitHub (the URL in `package.json` must match it exactly), then:

```bash
git init -b main
git add .
git commit -m "streamfetch-dl 1.0.0"
git remote add origin https://github.com/rjdev-X/streamfetch-dl.git
git push -u origin main
```

### 2. Publish the first version once

npm only lets you attach a Trusted Publisher to a package that already exists, so the very first publish is done once from
your computer:

```bash
npm login
npm run build
npm publish --access public
```

(`npm view streamfetch-dl` should say "404 Not Found" before you do this, which means the name is free.)

### 3. Let GitHub publish without a token (trusted publishing)

1. Open **npmjs.com → your package → Settings → Trusted Publisher → GitHub Actions**.
2. Fill in:
   - **Organization or user:** `rjdev-X`
   - **Repository:** `streamfetch-dl`
   - **Workflow filename:** `release.yml` (exactly, lowercase, with the extension)
   - **Environment:** leave empty
   - **Allowed actions:** tick **Allow npm publish**. This workflow publishes with `npm publish`, so without the tick npm
     refuses it. Leave **Allow npm dist-tag** unticked. (npm marks "Allow npm publish" as "not recommended" because a
     stage-only publisher needs your 2FA approval for every version; that is safer but cannot run nightly on its own.)
3. Press **Set up connection**. From now on the workflow gets a short-lived credential from GitHub and publishes with provenance. No password or
   token is stored anywhere.

> **Prefer a token?** Create an automation token on npmjs.com, add it as a repository secret named `NPM_TOKEN`
> (Settings → Secrets and variables → Actions), and the workflow uses it automatically. You can skip step 3 then.

### 4. Turn on the docs website

**Settings → Pages → Build and deployment → Source: GitHub Actions.** The `docs.yml` workflow then publishes the `site/`
folder to `https://rjdev-x.github.io/streamfetch-dl/` whenever it changes.

### 5. Let the workflow push to `main`

The release job commits the version bump and the tag. If you protect `main` with required pull requests, allow
`github-actions[bot]` to bypass the rule (Settings → Rules or Branches), or the push is refused.

Also check **Settings → Actions → General → Workflow permissions** and allow workflows to create issues. The workflow asks
for the permissions it needs itself, but an organization policy can restrict them.

### 6. Make the repository look good (optional, helps people find it)

- **About → Topics:** `youtube-downloader`, `yt-dlp`, `gallery-dl`, `video-downloader`, `audio-downloader`,
  `image-downloader`, `media-downloader`, `downloader`, `nodejs`, `typescript`, `cli`, `ffmpeg`, `mp3`, `tiktok-downloader`,
  `instagram-downloader`, `twitter-downloader`, `discord-bot`, `telegram-bot`, `npm-package`, `api`.
- **About → Website:** `https://rjdev-x.github.io/streamfetch-dl/`.
- **Settings → General → Social preview → Upload an image:** `docs/assets/social-preview.png` (1280×640). This is the picture
  shown when the link is shared on WhatsApp, X, Discord and so on. (GitHub accepts PNG, JPG and GIF here, not SVG.)

## Shipping the next release (1.0.3)

The code is already at version `1.0.3`; bump it yourself only if npm already has that number. Publish it by hand, or let the workflow do it:

- **By hand:** `npm run build && npm publish`, then `git tag v1.0.3 && git push --tags`.
- **With the workflow:** run **Actions → Release → Run workflow** with **bump: none**. It tests everything, tags `v1.0.3`,
  publishes to npm and creates the GitHub release. Do not pick `patch` here: the version is already bumped, so `patch`
  would publish `1.0.4` and leave `1.0.3` unused.

## Everyday use

| I want to...                    | Do this                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| Ship my own changes             | Merge to `main`, then **Actions → Release → Run workflow**, choose `patch`, `minor` or `major` |
| Write the release notes myself  | Put them under `## Unreleased` in `CHANGELOG.md` before running the workflow                   |
| Publish `package.json` as it is | Run the workflow with `none`                                                                   |
| Check engine versions right now | `node scripts/check-engines.mjs --dry-run`                                                     |
| Test with the real engines      | `npm run test:engines` (downloads yt-dlp and gallery-dl)                                       |
| Stop the nightly releases       | Disable the workflow in the Actions tab                                                        |

Releases by tag also work: pushing a tag such as `v1.2.0` that matches `package.json` publishes that version.

## What the nightly job does, step by step

1. Reads the newest yt-dlp release from GitHub and the newest gallery-dl release from Codeberg.
2. Compares them with `engines.json`. Nothing new: the job ends (a green, quiet run).
3. If a lookup fails (network hiccup) it only warns. A failed lookup is never treated as "a new version".
4. With a new version it runs lint, format check, type check, build, all tests, the export check (`publint`, `attw`), the
   packed-package smoke test and the real-engine smoke test.
5. Everything green: bumps the patch version and `CHANGELOG.md`, commits, tags `vX.Y.Z` and pushes.
6. The publish job (in the same workflow) checks that the tag matches `package.json`, publishes to npm, and creates the
   GitHub release with generated notes.
7. Anything red: no version, no tag, no publish, and an `auto-update` issue explains which step failed.

> **Good to know:** GitHub switches off scheduled workflows in a public repository after 60 days without any activity. The
> nightly releases are themselves activity, but if the engines go quiet for two months, open the Actions tab and press
> "Enable workflow" once.

## If something goes wrong

| Problem                             | Fix                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| npm says `E404` or "not authorized" | The package name does not exist yet (do step 2), the Trusted Publisher fields do not match exactly, or **Allow npm publish** is not ticked. |
| `repository.url` / provenance error | `package.json` must say `git+https://github.com/rjdev-X/streamfetch-dl.git`.                                                                |
| Push to `main` refused              | Branch protection: allow `github-actions[bot]` to bypass it (step 5).                                                                       |
| "version already exists" on npm     | Already published. The workflow skips it; bump the version for a new release.                                                               |
| An `auto-update` issue appeared     | A new yt-dlp/gallery-dl broke a test. Fix the code (or wait for an upstream fix); the next night retries.                                   |
| Pages deploy fails                  | Settings → Pages → Source must be "GitHub Actions" (step 4).                                                                                |

## Old package name

People who installed `@rjdev-x/ytdlp-core` can be pointed to the new name:

```bash
npm deprecate "@rjdev-x/ytdlp-core@*" "Renamed to streamfetch-dl. Run: npm install streamfetch-dl"
```
