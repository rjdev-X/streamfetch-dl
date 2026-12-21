import type { MediaFormat, Thumbnail, VideoInfo } from './types.js';
import { urlExpiresAt } from './utils/http.js';

/** One direct link to a stream or file. */
export interface LinkItem {
  formatId: string;
  label: string;
  container: string;
  protocol: string;
  width?: number;
  height?: number;
  fps?: number;
  hdr?: boolean;
  vcodec?: string;
  acodec?: string;
  /** Bits per second. */
  bitrate: number;
  sizeBytes?: number;
  url: string;
  /** Headers the site wants on the request (cookies and credentials are never included). */
  headers?: Record<string, string>;
}

export interface LinksResult {
  id: string;
  title: string;
  durationSec: number;
  /** Links that hold picture and sound together (usually capped at 720p on YouTube). */
  combined: LinkItem[];
  /** Picture only, best first. Pair one with an `audio` link for HD. */
  video: LinkItem[];
  /** Sound only, best first. */
  audio: LinkItem[];
  /** Pictures, best first: image files the site offers, then the thumbnails (for a photo post these are the photos). */
  images: LinkItem[];
  /** `true` when the link has no video or audio, only pictures (see `images`). */
  pictureOnly?: boolean;
  /** HLS / DASH playlists (only with `manifests: true`). */
  manifests: LinkItem[];
  /** When the first link stops working (epoch ms), if the site says so. */
  expiresAt?: number;
  /** Most sites tie links to the IP address that asked: download from the same machine that fetched them. */
  note: string;
}

export interface LinksOptions {
  /** Include HLS / DASH manifest links (they need a player or ffmpeg, not a plain download). Default false. */
  manifests?: boolean;
}

const SENSITIVE_HEADER = /^(cookie|authorization|proxy-authorization|set-cookie)$/i;

function describe(format: MediaFormat): LinkItem {
  const label =
    format.qualityLabel ??
    (format.kind === 'audio'
      ? `${format.bitrate ? `${Math.round(format.bitrate / 1000)}kbps ` : ''}${format.acodec?.split('.')[0] ?? format.container}`.trim()
      : format.height
        ? `${format.height}p`
        : format.id);
  const headers = Object.fromEntries(
    Object.entries(format.httpHeaders ?? {}).filter(([k]) => !SENSITIVE_HEADER.test(k)),
  );
  return {
    formatId: format.id,
    label,
    container: format.container,
    protocol: format.protocol,
    ...(format.width ? { width: format.width } : {}),
    ...(format.height ? { height: format.height } : {}),
    ...(format.fps ? { fps: format.fps } : {}),
    ...(format.hdr ? { hdr: true } : {}),
    ...(format.vcodec ? { vcodec: format.vcodec } : {}),
    ...(format.acodec ? { acodec: format.acodec } : {}),
    bitrate: format.bitrate,
    ...(format.contentLength ? { sizeBytes: format.contentLength } : {}),
    url: format.url as string,
    ...(Object.keys(headers).length ? { headers } : {}),
  };
}

function describeThumbnail(thumbnail: Thumbnail, index: number): LinkItem {
  let container = 'jpg';
  try {
    const ext = /\.([a-z0-9]{3,4})$/i.exec(new URL(thumbnail.url).pathname)?.[1]?.toLowerCase();
    if (ext) container = ext === 'jpeg' ? 'jpg' : ext;
  } catch {
    // keep jpg
  }
  return {
    formatId: `thumbnail-${index + 1}`,
    label: thumbnail.width && thumbnail.height ? `${thumbnail.width}x${thumbnail.height}` : 'picture',
    container,
    protocol: 'https',
    ...(thumbnail.width ? { width: thumbnail.width } : {}),
    ...(thumbnail.height ? { height: thumbnail.height } : {}),
    bitrate: 0,
    url: thumbnail.url,
  };
}

const isPlain = (format: MediaFormat): boolean => format.protocol === 'https' || format.protocol === 'http';
const byQuality = (a: MediaFormat, b: MediaFormat): number =>
  (b.height ?? 0) - (a.height ?? 0) || (b.fps ?? 0) - (a.fps ?? 0) || b.bitrate - a.bitrate;

/** Sort a video's formats into direct links, best first. */
export function buildLinks(info: VideoInfo, options: LinksOptions = {}): LinksResult {
  const usable = info.formats.filter((f) => f.url);
  const direct = usable.filter(isPlain);
  const expiries = usable.map((f) => urlExpiresAt(f.url)).filter((t): t is number => t !== undefined);
  return {
    id: info.id,
    title: info.title,
    durationSec: info.durationSec,
    combined: direct
      .filter((f) => f.kind === 'muxed')
      .sort(byQuality)
      .map(describe),
    video: direct
      .filter((f) => f.kind === 'video')
      .sort(byQuality)
      .map(describe),
    audio: direct
      .filter((f) => f.kind === 'audio')
      .sort((a, b) => b.bitrate - a.bitrate)
      .map(describe),
    images: [
      ...direct.filter((f) => f.kind === 'image').map(describe),
      ...info.thumbnails
        .filter((t) => !direct.some((f) => f.url === t.url))
        .map((t, i) => describeThumbnail(t, i)),
    ],
    ...(info.pictureOnly ? { pictureOnly: true } : {}),
    manifests: options.manifests
      ? usable
          .filter((f) => !isPlain(f))
          .sort(byQuality)
          .map(describe)
      : [],
    ...(expiries.length ? { expiresAt: Math.min(...expiries) } : {}),
    note: 'These links are usually tied to the IP address that requested them and expire after a few hours. Download from the same machine, or use stream()/download() instead.',
  };
}
