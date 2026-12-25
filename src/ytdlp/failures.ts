import { isUnpackFailure, lastScratch } from './scratch.js';
import {
  AgeRestrictedError,
  AuthRequiredError,
  BotCheckError,
  DrmProtectedError,
  EngineStartError,
  ExtractorError,
  FfmpegNotFoundError,
  InvalidArgumentError,
  LiveStreamError,
  MembersOnlyError,
  NetworkError,
  NoSuitableFormatError,
  PoTokenError,
  PrivateVideoError,
  RateLimitedError,
  RegionBlockedError,
  UnsupportedUrlError,
  VideoUnavailableError,
  YtDlpError,
  type StreamFetchError,
} from '../errors.js';

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/** The most informative error line yt-dlp printed (without colour codes). */
export function errorMessage(stderr: string): string {
  const lines = stderr
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((l) => l.trim());
  const errors = lines.filter((l) => /^ERROR:/i.test(l));
  const line = errors.at(-1) ?? lines.filter(Boolean).at(-1) ?? 'yt-dlp failed without output';
  return line.replace(/^ERROR:\s*/i, '').replace(/^(?:\[[^\]]+\]\s*)+/, (m) => m.trim() + ' ');
}

/** The `WARNING:` lines yt-dlp printed (colour codes removed, duplicates dropped, at most 8). */
export function warningLines(stderr: string): string[] {
  const seen = new Set<string>();
  for (const raw of stderr.replace(ANSI, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^WARNING:/i.test(line)) continue;
    seen.add(
      line
        .replace(/^WARNING:\s*/i, '')
        .replace(/\s+/g, ' ')
        .slice(0, 400),
    );
    if (seen.size >= 8) break;
  }
  return [...seen];
}

/** True when the warnings point at the machine running yt-dlp (no JS runtime, challenge solver) rather than at a login. */
export function blamesSolver(warnings: readonly string[]): boolean {
  return warnings.some((w) => /javascript runtime|js runtime|challenge|\bejs\b|solver/i.test(w));
}

/** Why yt-dlp came back without any downloadable format, from its warnings, with what to do about it. */
export function explainNoFormats(warnings: readonly string[]): { reason: string; hint: string } | undefined {
  if (warnings.length === 0) return undefined;
  const find = (re: RegExp) => warnings.find((w) => re.test(w));
  if (find(/no supported javascript runtime|js runtime/i)) {
    return {
      reason: 'yt-dlp found no JavaScript runtime',
      hint: 'YouTube needs one to unlock the formats. Run on Node 22+ (streamfetch-dl hands it to yt-dlp itself), or install Deno, then check `streamfetch-dl doctor`.',
    };
  }
  if (find(/challenge|\bejs\b|solver/i)) {
    return {
      reason: "yt-dlp could not solve YouTube's player challenge",
      hint: 'Update the engine (`streamfetch-dl engine --update`) and make sure the host can run Node 22+ or Deno. Using no login (`--anonymous`) avoids the challenge for most videos.',
    };
  }
  if (find(/sabr/i)) {
    return {
      reason: 'YouTube serves this login only through SABR streaming',
      hint: 'Another login or no login (`--anonymous`) usually works: the cookie server rotates logins for you.',
    };
  }
  if (find(/po[ _-]?token/i)) {
    return {
      reason: 'YouTube wants a PO token for these formats',
      hint: 'Provide --po-token and --visitor-data, or use a login-free request (`--anonymous`).',
    };
  }
  if (find(/no longer valid|rotated/i)) {
    return {
      reason: 'the YouTube login (cookies) is no longer valid',
      hint: 'YouTube rotated that session. Export fresh cookies for it, or use another login; the cookie server rotates to the next one for you.',
    };
  }
  if (find(/sign in|log ?in|not a bot|cookies/i)) {
    return {
      reason: 'YouTube asked for a login',
      hint: 'Use a working cookies.txt or let the cookie server provide one.',
    };
  }
  return undefined;
}

export type FailureKind = 'extract' | 'download';

/** Map yt-dlp's wording onto streamfetch-dl's typed errors so callers can branch on `error.code`. */
export function classifyFailure(stderr: string, kind: FailureKind, input?: string): StreamFetchError {
  const message = errorMessage(stderr);
  const text = stderr.replace(ANSI, '');
  const opts = {
    details: { stderr: text.slice(-4000), stale: kind === 'download' && isStaleStreamFailure(text) },
  };

  // The engine could not even unpack itself (PyInstaller bootloader): a machine problem, not a video problem.
  if (isUnpackFailure(text)) {
    const scratch = lastScratch();
    const mib = scratch?.freeBytes === undefined ? undefined : Math.round(scratch.freeBytes / 1048576);
    const line = text
      .split(/\r?\n/)
      .find((l) => /\[PYI-\d+/.test(l))
      ?.trim();
    return new EngineStartError(
      `The downloader could not start: it unpacks itself into ${scratch?.dir ?? 'the temp folder'}, which ` +
        `${mib === undefined ? 'is full or too small' : `has only ${mib} MB free`} (it needs about 150 MB per running copy).`,
      {
        details: { ...opts.details, tempDir: scratch?.dir, freeMiB: mib, output: line },
      },
    );
  }
  // The downloader rejected a command-line value (a typo of ours or the caller's), which no retry or update fixes.
  const usage = /^\s*(?:yt-dlp|gallery-dl): error: (.+)$/im.exec(text);
  if (usage) {
    return new InvalidArgumentError(`The downloader rejected an option: ${usage[1]?.trim()}`, {
      hint: "Check the option value and its spelling; the text above is the downloader's own complaint.",
      ...opts,
    });
  }
  if (/Unsupported URL/i.test(text)) return new UnsupportedUrlError(input ?? message, opts);
  if (/confirm you.?re not a bot/i.test(text)) return new BotCheckError(message, opts);
  if (/confirm your age|age[- ]restrict|age verification|inappropriate for some users/i.test(text))
    return new AgeRestrictedError(message, opts);
  if (/private video|this video is private|is a private/i.test(text))
    return new PrivateVideoError(message, opts);
  if (
    /members[- ]only|join this channel|channel'?s members|available to members|subscriber[- ]only/i.test(text)
  )
    return new MembersOnlyError(message, opts);
  if (
    /not (?:made )?available in your (?:country|region)|geo[- ]?(?:restrict|block)|blocked it in your country|uploader has not made this video available in your/i.test(
      text,
    )
  )
    return new RegionBlockedError(message, opts);
  if (/\bDRM\b|drm[- ]protected|has_drm/i.test(text) && /protect|DRM/.test(message))
    return new DrmProtectedError(message, opts);
  if (/live event will begin|premieres? in|will begin in|this live event|scheduled for/i.test(text))
    return new LiveStreamError(message, opts);
  if (/\bPO ?token\b|po_token|GVS PO/i.test(text) && /ERROR/.test(text))
    return new PoTokenError(message, opts);
  if (/HTTP Error 429|Too Many Requests|rate[- ]?limit(?:ed)?/i.test(text))
    return new RateLimitedError(message, opts);
  if (/Requested format is not available|no (?:video )?formats? (?:found|available)/i.test(text))
    return new NoSuitableFormatError(message, opts);
  if (/ffmpeg(?:\/ffprobe)? (?:and ffprobe )?(?:is )?not found|ffprobe and ffmpeg not found/i.test(text))
    return new FfmpegNotFoundError(message, opts);
  if (
    /log ?in|sign ?in|authenticat|requires? (?:an? )?(?:account|login)|use --cookies|cookies? (?:are|is) (?:needed|required)|login required|password/i.test(
      text,
    )
  )
    return new AuthRequiredError(message, opts);
  if (
    /video unavailable|has been removed|no longer available|does not exist|not found|terminated|account.*closed|HTTP Error 404|this video isn.?t available|content isn.?t available/i.test(
      text,
    )
  )
    return new VideoUnavailableError(message, opts);
  if (
    /getaddrinfo|name resolution|connection (?:refused|reset|aborted|timed out)|timed out|network is unreachable|failed to establish|unable to download (?:webpage|json)|remote end closed|SSL|certificate|HTTP Error 5\d\d|IncompleteRead|ProxyError|proxy/i.test(
      text,
    )
  )
    return new NetworkError(message, opts);
  return kind === 'extract' ? new ExtractorError(message, opts) : new YtDlpError(message, opts);
}

/** True when the media URL itself went stale (expired signature, revoked token), so a fresh extraction helps. */
export function isStaleStreamFailure(stderr: string): boolean {
  return /HTTP Error (?:401|403|404|410)|Forbidden|\bGone\b|expired|signature|unable to download video data/i.test(
    stderr.replace(ANSI, ''),
  );
}
