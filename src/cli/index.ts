import { normalizeArgv, restoreStringOptions } from './argv.js';
import { cac } from 'cac';
import pc from 'picocolors';
import pkg from '../../package.json' with { type: 'json' };
import { runEngine, runSearch, runSites, type EngineFlags, type SearchFlags } from './commands.js';
import {
  runConvert,
  runFrame,
  runGif,
  runImages,
  runInit,
  runLinks,
  runTree,
  type ToolFlags,
} from './images.js';
import { runDoctor } from './doctor.js';
import { parseFlags, type RawFlags } from './flags.js';
import { EXIT, exitCodeFor, printError } from './output.js';
import { runDownloadCommand } from './run.js';
import { checkForUpdate } from './update.js';

const DISCLAIMER =
  'For personal use with content you own, public-domain or Creative Commons material, or where you have\n' +
  "permission. Respect each site's Terms of Service and copyright law. Powered by yt-dlp; not affiliated with\n" +
  'YouTube, Google or any supported site.';

export async function main(argv: string[]): Promise<number> {
  const cli = cac('streamfetch-dl');
  let exitCode: number = EXIT.OK;

  cli
    .command(
      '[...urls]',
      'Download video or audio from YouTube or any of 1,700+ sites (wizard when run without options)',
    )
    .option(
      '-q, --quality <quality>',
      'best, worst, 4320p (8K), 2160p, 1080p, 720p60, 144p ... (default: best)',
    )
    .option('-a, --audio', 'Audio only')
    .option('--image', 'Save the picture/image file when the link is an image')
    .option('--all-formats', 'Save every format the site offers as its own file (originals, no merge)')
    .option('--format-ids <ids>', 'Save only these format ids as separate files, e.g. 137,251')
    .option('--thumbnails', 'Save the thumbnail (best size) instead of the video')
    .option('--all-thumbnails', 'Save every thumbnail size')
    .option(
      '-f, --format <format>',
      'Audio format: mp3, m4a, aac, opus, ogg, flac, wav, original (implies --audio)',
    )
    .option('-b, --audio-bitrate <rate>', 'Bitrate when converting audio, e.g. 192k (default: 192k)')
    .option('-c, --container <container>', 'Video container: mp4, mkv, webm (default: mp4)')
    .option('-o, --output <dir>', 'Output folder (default: current folder)')
    .option(
      '-n, --filename <template>',
      'Filename template: {title} {id} {author} {height} {fps} {date} {extractor} ...',
    )
    .option('--format-id-video <id>', 'Exact video format id (see --list)')
    .option('--format-id-audio <id>', 'Exact audio format id (see --list)')
    .option('--itag-video <id>', 'Alias of --format-id-video')
    .option('--itag-audio <id>', 'Alias of --format-id-audio')
    .option('--start <time>', 'Trim start, e.g. 1:30 or 90')
    .option('--end <time>', 'Trim end, e.g. 2:45')
    .option('--lang <code>', 'Audio language track, e.g. en, de (multi-language videos)')
    .option('--subs <langs>', 'Subtitles to fetch: en,de or en.* or all')
    .option('--auto-subs', 'Include auto-generated captions with --subs')
    .option('--subs-mode <mode>', 'file (default), embed or both')
    .option('--hdr', 'Prefer HDR streams (HDR10, HLG, Dolby Vision)')
    .option('--strict', 'Fail instead of falling back to a lower quality')
    .option('--allow-transcode', 'Re-encode instead of switching to mkv when codecs do not fit the container')
    .option('--native', 'Let yt-dlp do the whole download (merge, post-processing, all its features)')
    .option(
      '--format-selector <expr>',
      'Raw yt-dlp -f expression, e.g. "bv*[height<=1080]+ba/b" (implies --native)',
    )
    .option('--live', 'Record a live stream (native mode)')
    .option('--live-from-start', 'Record a live stream from its beginning')
    .option('--list', 'List available qualities and formats, then exit')
    .option('--json', 'Print video/playlist info as JSON, then exit')
    .option('--raw', "Print yt-dlp's complete info dict as JSON, then exit")
    .option('--playlist', 'For links with both a video and a playlist, download the whole playlist')
    .option('--playlist-items <spec>', 'Only these playlist items, yt-dlp syntax: 1:10,15')
    .option('--concurrency <n>', 'Parallel downloads for playlists/multiple links (default: 2)')
    .option('--cookies <file>', 'Your own Netscape cookies.txt (any site); replaces the built-in logins')
    .option('--cookies-from-browser <spec>', 'Read cookies from a browser: chrome, firefox:profile, edge ...')
    .option('--anonymous', 'Disable the built-in logins and cookies; sign-out access only')
    .option('--username <user>', 'Account login for sites that support it')
    .option('--password <password>', 'Account password (or set STREAMFETCH_PASSWORD)')
    .option('--twofactor <code>', 'Two-factor code')
    .option('--video-password <password>', 'Password for a protected video (Vimeo, ...)')
    .option('--netrc', 'Use credentials from ~/.netrc')
    .option('--proxy <url>', 'HTTP(S)/SOCKS proxy (default: HTTPS_PROXY / HTTP_PROXY)')
    .option('--location <country>', 'Fake viewer country, e.g. US (geo-bypass)')
    .option('--impersonate <client>', 'Browser impersonation for TLS-fingerprinting sites, e.g. chrome')
    .option('--po-token <token>', 'YouTube Proof-of-Origin token (requires --visitor-data)')
    .option('--visitor-data <data>', 'Visitor data the PO token was minted for')
    .option('--client <names>', 'YouTube player clients, comma-separated: tv, web_safari, mweb, ios ...')
    .option('--extractor-args <args>', 'yt-dlp extractor args, IE:key=value;key=value (repeatable)')
    .option('--ytdlp-arg <arg>', 'Pass one raw argument to yt-dlp (repeatable)')
    .option('--ytdlp-path <file>', 'Use this yt-dlp binary (default: managed copy, kept up to date)')
    .option('--ytdlp-channel <channel>', 'yt-dlp release channel: stable, nightly, master')
    .option('--gallerydl-path <file>', 'Use this gallery-dl binary (default: managed copy, kept up to date)')
    .option('--no-gallery', 'Never try gallery-dl for links yt-dlp does not support')
    .option('--range <spec>', 'Pictures only (gallery-dl): which ones, e.g. 1-10 or 3,5,9-')
    .option('--limit <n>', 'Pictures only (gallery-dl): stop after N files')
    .option('--no-auto-update', 'Do not refresh the managed yt-dlp and gallery-dl automatically')
    .option(
      '--js-runtime <runtime>',
      'JavaScript runtime for YouTube, name[:path] (default: the running one)',
    )
    .option('--engine <engine>', 'Download engine: auto, ytdlp, direct (default: auto)')
    .option('--rate-limit <rate>', 'Limit each download, e.g. 2M')
    .option('--fragments <n>', 'Parallel fragments for HLS/DASH (default: 4)')
    .option('--overwrite', 'Replace existing files')
    .option('--skip-existing', 'Skip videos whose output file already exists')
    .option('--no-embed', 'Do not embed metadata or thumbnail')
    .option('--no-thumbnail', 'Do not embed the thumbnail')
    .option('-y, --yes', 'Never prompt; use defaults for anything not given')
    .option('-v, --verbose', 'Verbose logging and full error details')
    .example('streamfetch-dl https://youtu.be/dQw4w9WgXcQ')
    .example('streamfetch-dl <url> -q 2160p --hdr -o ./downloads')
    .example('streamfetch-dl <url> -q 4320p -c mkv')
    .example('streamfetch-dl <url> -f mp3 -b 320k')
    .example('streamfetch-dl <url> --subs en,hi --subs-mode embed')
    .example('streamfetch-dl <url> --start 1:00 --end 2:30')
    .example('streamfetch-dl <playlist-url> -q 720p --concurrency 3 --playlist-items 1:10')
    .example('streamfetch-dl https://vimeo.com/... --video-password secret')
    .example('streamfetch-dl <url> --native --ytdlp-arg --sponsorblock-remove --ytdlp-arg sponsor')
    .example('streamfetch-dl <url> --all-formats -o ./every-format')
    .example('streamfetch-dl <url> --format-ids 137,251 -o ./raw')
    .example('streamfetch-dl <url> --thumbnails')
    .example('streamfetch-dl <url> --list')
    .example('streamfetch-dl https://www.reddit.com/r/EarthPorn/ --limit 10   (pictures, automatic)')
    .action(async (urls: string[], flags: RawFlags) => {
      exitCode = await runDownloadCommand(urls.map(String), flags);
    });

  cli
    .command('search <...query>', 'Search YouTube (or --site soundcloud, ...) and list results')
    .option('-n, --limit <n>', 'Number of results (default: 10)')
    .option('--site <site>', 'youtube (default), soundcloud, niconico, bilibili, bandcamp or a yt-dlp prefix')
    .option('--json', 'Print results as JSON')
    .option('--cookies <file>', 'Your own Netscape cookies.txt')
    .option('--anonymous', 'Do not use the built-in logins')
    .option('--proxy <url>', 'HTTP(S)/SOCKS proxy')
    .option('--ytdlp-path <file>', 'Use this yt-dlp binary')
    .option('-v, --verbose', 'Verbose logging')
    .action(async (query: string[], flags: SearchFlags) => {
      exitCode = await runSearch(query.map(String), flags);
    });

  cli
    .command('sites [filter]', 'List every site yt-dlp can download from')
    .option('--json', 'Print as JSON')
    .option('--ytdlp-path <file>', 'Use this yt-dlp binary')
    .option('-v, --verbose', 'Verbose logging')
    .action(async (filter: string | undefined, flags: RawFlags) => {
      exitCode = await runSites(filter, flags);
    });

  /** The options every tool command shares; `writes: false` for commands that only print and save nothing. */
  const toolOptions = (command: ReturnType<typeof cli.command>, { writes = true } = {}) =>
    (writes
      ? command
          .option('-o, --output <path>', 'Output file or folder')
          .option('--overwrite', 'Replace an existing file')
      : command
    )
      .option('--cookies <file>', 'Your own Netscape cookies.txt')
      .option('--anonymous', 'Do not use the built-in logins')
      .option('--proxy <url>', 'HTTP(S)/SOCKS proxy')
      .option('--ytdlp-path <file>', 'Use this yt-dlp binary')
      .option('--gallerydl-path <file>', 'Use this gallery-dl binary')
      .option('--no-auto-update', 'Do not refresh yt-dlp / gallery-dl automatically')
      .option('-v, --verbose', 'Verbose logging and full error details');

  toolOptions(
    cli
      .command(
        'images <url>',
        'Download or list the pictures of a gallery, profile, album or board (hundreds of sites, via gallery-dl)',
      )
      .option('--list', 'Only list the pictures')
      .option('--json', 'Print the list as JSON')
      .option('--range <spec>', 'Which pictures, e.g. 1-10 or 3,5,9-')
      .option('--limit <n>', 'Stop after N pictures')
      .option('--sleep <seconds>', 'Pause between requests (be polite to sites)')
      .option(
        '--cookies-from-browser <spec>',
        'Use the login of an installed browser: firefox, chrome:Profile 1 ...',
      )
      .option('-n, --filename <format>', 'gallery-dl filename format, e.g. {id}_{num}.{extension}')
      .example('streamfetch-dl images https://www.reddit.com/r/EarthPorn/ --limit 20 -o ./pictures')
      .example('streamfetch-dl images https://imgur.com/a/xxxx --list'),
  ).action(async (url: string | undefined, flags: ToolFlags) => {
    exitCode = await runImages(url, flags);
  });

  toolOptions(
    cli
      .command('gif <input>', 'Turn part of a video (file or link) into a GIF')
      .option('--start <time>', 'Where the GIF starts, e.g. 1:30 or 90 (default 0)')
      .option('--duration <seconds>', 'Length in seconds (default 5)')
      .option('--end <time>', 'Where it ends (alternative to --duration)')
      .option('--fps <n>', 'Frames per second, 1-30 (default 12)')
      .option('--width <px>', 'Width in pixels, never enlarged (default 480)')
      .option('--loop <n>', '0 = forever (default), -1 = play once')
      .example('streamfetch-dl gif clip.mp4 --start 0:10 --duration 4')
      .example('streamfetch-dl gif https://youtu.be/dQw4w9WgXcQ --start 43 --duration 3 -o rick.gif'),
  ).action(async (input: string | undefined, flags: ToolFlags) => {
    exitCode = await runGif(input, flags);
  });

  toolOptions(
    cli
      .command('frame <input>', 'Save one picture from a video (file or link)')
      .option('--at <time>', 'Moment to capture, e.g. 1:30 (default 0)')
      .option('--to <format>', 'jpg (default), png, webp, gif, bmp')
      .option('--width <px>', 'Resize to this width')
      .option('--quality <1-100>', 'Quality for jpg/webp (default 90)')
      .example('streamfetch-dl frame movie.mp4 --at 1:23 --to png'),
  ).action(async (input: string | undefined, flags: ToolFlags) => {
    exitCode = await runFrame(input, flags);
  });

  toolOptions(
    cli
      .command('convert <picture>', 'Convert or resize a picture: jpg, png, webp, gif, bmp')
      .option('--to <format>', 'Target format')
      .option('--width <px>', 'Resize to this width (aspect ratio kept)')
      .option('--quality <1-100>', 'Quality for jpg/webp (default 90)')
      .example('streamfetch-dl convert photo.png --to webp --width 1280'),
  ).action(async (input: string | undefined, flags: ToolFlags) => {
    exitCode = await runConvert(input, flags);
  });

  toolOptions(
    cli
      .command('links <url>', 'Print direct links to every video, audio and picture stream')
      .option('--manifests', 'Also list HLS/DASH playlists')
      .option('--json', 'Print as JSON'),
    { writes: false },
  ).action(async (url: string | undefined, flags: ToolFlags) => {
    exitCode = await runLinks(url, flags);
  });

  toolOptions(
    cli
      .command('tree <url>', 'Show the structure of a playlist, channel, album or profile')
      .option('--depth <n>', 'How many levels of groups to open, 0-3 (default 0)')
      .option('--items <spec>', 'Only these items, e.g. 1:20')
      .option('--json', 'Print as JSON'),
    { writes: false },
  ).action(async (url: string | undefined, flags: ToolFlags) => {
    exitCode = await runTree(url, flags);
  });

  cli
    .command('init [dir]', 'Create ready-to-run example files (a script and an HTTP API server)')
    .option('--force', 'Replace files that already exist')
    .action(async (dir: string | undefined, flags: ToolFlags) => {
      exitCode = await runInit(dir, flags);
    });

  cli
    .command('engine', 'Show, install or update yt-dlp (or gallery-dl with --gallery)')
    .option('--gallery', 'Act on gallery-dl instead of yt-dlp')
    .option('--update', 'Update the managed yt-dlp to the latest release')
    .option('--force', 'Reinstall even if already up to date')
    .option('--rollback', 'Go back to the previous yt-dlp version (kept after every update)')
    .option('--ytdlp-channel <channel>', 'stable (default), nightly or master')
    .option('--ytdlp-path <file>', 'Inspect this binary instead')
    .option('--gallerydl-path <file>', 'Inspect this gallery-dl binary instead')
    .option('--proxy <url>', 'Proxy for downloading')
    .action(async (flags: EngineFlags) => {
      exitCode = await runEngine(flags);
    });

  cli
    .command('doctor', 'Check Node, ffmpeg, yt-dlp, cache and connectivity (attach to bug reports)')
    .option('--offline', 'Skip network checks')
    .option('--cookies <file>', 'Cookies file to test with')
    .option('--anonymous', 'Test signed-out playback without the built-in session')
    .option('--proxy <url>', 'Proxy to test with')
    .option('--ytdlp-path <file>', 'yt-dlp binary to test')
    .action(async (flags: RawFlags & { offline?: boolean }) => {
      const { instance } = parseFlags({
        ...(flags.cookies ? { cookies: flags.cookies } : {}),
        ...(flags.anonymous ? { anonymous: true } : {}),
        ...(flags.proxy ? { proxy: flags.proxy } : {}),
        ...(flags.ytdlpPath ? { ytdlpPath: flags.ytdlpPath } : {}),
      });
      exitCode = await runDoctor(pkg.version, instance, Boolean(flags.offline));
    });

  cli.help((sections) => [...sections, { title: 'Notice', body: pc.dim(DISCLAIMER) }]);
  cli.version(pkg.version, '--version');

  const updateNotice = checkForUpdate(pkg.name, pkg.version);
  try {
    const args = normalizeArgv(argv, cli);
    cli.parse(args, { run: false });
    restoreStringOptions(cli.options, args, cli);
    if (cli.options.help || cli.options.version) return EXIT.OK;
    await cli.runMatchedCommand();
  } catch (error) {
    printError(error, Boolean(cli.options.verbose));
    return exitCodeFor(error);
  }
  const notice = await Promise.race([
    updateNotice,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 300).unref()),
  ]);
  if (notice) process.stderr.write(`\n${notice}\n`);
  return exitCode;
}

main(process.argv).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    printError(error, true);
    process.exitCode = EXIT.GENERIC;
  },
);
