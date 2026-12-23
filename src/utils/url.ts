import { InvalidUrlError } from '../errors.js';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,}$/;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'gaming.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const ID_PATH_PREFIXES = ['shorts', 'embed', 'live', 'v', 'e', 'watch'];

export interface ParsedTarget {
  videoId?: string;
  playlistId?: string;
}

export function isVideoId(value: string): boolean {
  return VIDEO_ID.test(value);
}

/** Unrecognized input returns an empty target. */
export function parseTarget(input: string): ParsedTarget {
  const raw = input.trim();
  if (VIDEO_ID.test(raw)) return { videoId: raw };

  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return {};
  }

  const host = url.hostname.toLowerCase();
  const result: ParsedTarget = {};

  const list = url.searchParams.get('list');
  if (list && PLAYLIST_ID.test(list)) result.playlistId = list;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    if (id && VIDEO_ID.test(id)) result.videoId = id;
    return result;
  }

  if (!YOUTUBE_HOSTS.has(host)) return {};

  const v = url.searchParams.get('v');
  if (v && VIDEO_ID.test(v)) {
    result.videoId = v;
    return result;
  }

  const segments = url.pathname.split('/').filter(Boolean);
  const [first, second] = segments;
  if (first && second && ID_PATH_PREFIXES.includes(first.toLowerCase()) && VIDEO_ID.test(second)) {
    result.videoId = second;
  }
  return result;
}

export function parseVideoId(input: string): string {
  const { videoId } = parseTarget(input);
  if (!videoId) throw new InvalidUrlError(input);
  return videoId;
}

export function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

const SEARCH_PREFIX = /^[a-z][a-z0-9]*search(?:date|all)?\d*:/i;
const BARE_PLAYLIST_ID = /^(?:PL|OL|UU|FL|RD|LL|WL|UL)[A-Za-z0-9_-]{10,}$/;
const DOMAIN_LIKE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i;

const STREAM_PROTOCOLS = /^(?:https?|rtmps?|rtmpe|rtmpt|rtsp|mmsh?):$/i;

/**
 * Turn user input into something yt-dlp understands: a URL, a search expression (`ytsearch5:lofi`),
 * a bare YouTube video ID or a bare YouTube playlist ID. Any other site is passed through untouched.
 */
export function normalizeInput(input: string): string {
  if (typeof input !== 'string') throw new InvalidUrlError(String(input));
  const raw = input.trim();
  if (!raw) throw new InvalidUrlError(input);
  if (VIDEO_ID.test(raw)) return watchUrl(raw);
  if (BARE_PLAYLIST_ID.test(raw)) return `https://www.youtube.com/playlist?list=${raw}`;
  if (SEARCH_PREFIX.test(raw)) return raw;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let protocol: string;
    try {
      protocol = new URL(raw).protocol;
    } catch {
      throw new InvalidUrlError(input);
    }
    // Only network links: `file://` would let a caller who passes user input read local files.
    if (!STREAM_PROTOCOLS.test(protocol)) throw new InvalidUrlError(input);
    return raw;
  }
  if (DOMAIN_LIKE.test(raw)) return `https://${raw}`;
  throw new InvalidUrlError(input);
}

/** True for `ytsearch5:...`-style inputs that resolve to a list of results. */
export function isSearchInput(input: string): boolean {
  return SEARCH_PREFIX.test(input.trim());
}
