import {
  AgeRestrictedError,
  AuthRequiredError,
  BotCheckError,
  DrmProtectedError,
  ExtractorError,
  FfmpegNotFoundError,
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

export type FailureKind = 'extract' | 'download';

/** Map yt-dlp's wording onto streamfetch-dl's typed errors so callers can branch on `error.code`. */
export function classifyFailure(stderr: string, kind: FailureKind, input?: string): StreamFetchError {
  const message = errorMessage(stderr);
  const text = stderr.replace(ANSI, '');
  const opts = {
    details: { stderr: text.slice(-4000), stale: kind === 'download' && isStaleStreamFailure(text) },
  };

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
