import { ExtractorError } from '../errors.js';
import type {
  AudioTrack,
  Chapter,
  DynamicRange,
  MediaFormat,
  PlaylistEntry,
  PlaylistInfo,
  SubtitleTrack,
  Thumbnail,
  VideoInfo,
} from '../types.js';

/** yt-dlp's info dict. Shapes vary by site, so every field is read defensively. */
export type RawInfo = Record<string, unknown>;

export const IMAGE_EXTS = new Set([
  'gif',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'avif',
  'bmp',
  'tif',
  'tiff',
  'heic',
  'heif',
  'apng',
  'svg',
  'ico',
  'jxl',
]);

const AUDIO_EXTS = new Set([
  'm4a',
  'mp3',
  'aac',
  'ogg',
  'oga',
  'opus',
  'flac',
  'wav',
  'weba',
  'wma',
  'aiff',
  'alac',
  'mka',
  'ac3',
  'eac3',
]);

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function rec(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function isNone(codec: unknown): boolean {
  return codec === 'none';
}

const DYNAMIC_RANGES: Record<string, DynamicRange> = {
  sdr: 'SDR',
  hdr: 'HDR',
  hdr10: 'HDR10',
  'hdr10+': 'HDR10+',
  hlg: 'HLG',
  dv: 'DV',
  'dolby vision': 'DV',
};

export function parseDynamicRange(value: unknown, label: string | undefined): DynamicRange {
  const known = typeof value === 'string' ? DYNAMIC_RANGES[value.trim().toLowerCase()] : undefined;
  if (known) return known;
  return label && /\bhdr\b/i.test(label) ? 'HDR' : 'SDR';
}

/** Sites label by the shorter side; reading the label keeps 1920x804 films at "1080p". */
function labelHeight(note: string | undefined): number | undefined {
  const match = note ? /^(\d{3,4})p/i.exec(note.trim()) : undefined;
  return match ? Number(match[1]) : undefined;
}

export function qualityLabelFor(
  height: number | undefined,
  width: number | undefined,
  fps: number | undefined,
  dynamicRange: DynamicRange,
  note?: string,
): string | undefined {
  const p = labelHeight(note) ?? (height && width ? Math.min(height, width) : height);
  if (!p) return undefined;
  const hdr = dynamicRange !== 'SDR' ? ` ${dynamicRange}` : '';
  return `${p}p${fps && Math.round(fps) > 30 ? Math.round(fps) : ''}${hdr}`;
}

export function audioTrackName(note: string | undefined, language: string): string {
  if (!note) return language;
  // "English (United States) original (default), medium" -> "English (United States) original"
  const head = note
    .split(',')[0]
    ?.replace(/\s*\(default\)\s*/i, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return head || language;
}

/** One yt-dlp format → MediaFormat; undefined for DRM, storyboards and anything that is not media. */
export function normalizeFormat(raw: RawInfo): MediaFormat | undefined {
  const id = str(raw.format_id);
  if (!id) return undefined;
  if (raw.has_drm === true || raw._has_drm === true) return undefined;

  const protocol = str(raw.protocol) ?? 'https';
  if (protocol === 'mhtml') return undefined;
  const ext = (str(raw.ext) ?? '').toLowerCase();
  if (ext === 'mhtml' || ext === 'vtt' || ext === 'srt') return undefined;

  const vcodecRaw = raw.vcodec;
  const acodecRaw = raw.acodec;
  const vNone = isNone(vcodecRaw);
  const aNone = isNone(acodecRaw);
  const isImage = IMAGE_EXTS.has(ext) && (vNone || !str(vcodecRaw)) && (aNone || !str(acodecRaw));
  if (vNone && aNone && !isImage) return undefined;

  const vcodec = !vNone ? str(vcodecRaw) : undefined;
  const acodec = !aNone ? str(acodecRaw) : undefined;
  const height = num(raw.height);
  const width = num(raw.width);
  const hasPixels = Boolean(height || width);
  const audioByExt = AUDIO_EXTS.has(ext);

  let kind: MediaFormat['kind'];
  if (isImage) kind = 'image';
  else if (vNone) kind = 'audio';
  else if (aNone) kind = 'video';
  else if (!vcodec && !acodec) kind = hasPixels || !audioByExt ? 'muxed' : 'audio';
  else if (vcodec && acodec) kind = 'muxed';
  else if (acodec && !vcodec) kind = hasPixels ? 'muxed' : 'audio';
  else kind = audioByExt ? 'audio' : 'muxed';

  const note = str(raw.format_note);
  const fps = num(raw.fps);
  const dynamicRange = kind === 'audio' ? undefined : parseDynamicRange(raw.dynamic_range, note);
  const tbr = num(raw.tbr) ?? ((num(raw.vbr) ?? 0) + (num(raw.abr) ?? 0) || undefined);
  const bitrate = tbr ? Math.round(tbr * 1000) : 0;

  const format: MediaFormat = {
    id,
    protocol,
    kind,
    container: ext === 'mp4' && kind === 'audio' ? 'm4a' : ext || 'mp4',
    bitrate,
  };
  if (/^\d+$/.test(id)) format.itag = Number(id);
  const url = str(raw.url) ?? str(raw.manifest_url) ?? str(raw.fragment_base_url);
  if (url) format.url = url;
  if (vcodec) format.vcodec = vcodec;
  if (acodec) format.acodec = acodec;
  if (note) format.note = note;
  const headers = rec(raw.http_headers);
  if (headers) {
    format.httpHeaders = Object.fromEntries(
      Object.entries(headers).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  }
  const size = num(raw.filesize) ?? num(raw.filesize_approx);
  if (size) format.contentLength = Math.round(size);
  if (tbr) format.avgBitrate = bitrate;

  if (kind !== 'audio') {
    if (width) format.width = width;
    if (height) format.height = height;
    if (fps) format.fps = fps;
    const range = dynamicRange as DynamicRange;
    format.dynamicRange = range;
    if (range !== 'SDR') format.hdr = true;
    const label = qualityLabelFor(height, width, fps, range, note);
    if (label) format.qualityLabel = label;
  }
  if (kind === 'audio' || kind === 'muxed') {
    const asr = num(raw.asr);
    if (asr) format.audioSampleRate = asr;
    const channels = num(raw.audio_channels);
    if (channels) format.audioChannels = channels;
    if (id.endsWith('-drc') || /\bdrc\b/i.test(note ?? '')) format.isDrc = true;
  }
  return format;
}

/** Mark the default track per language group and attach track info to audio formats. */
function attachAudioTracks(rawFormats: RawInfo[], formats: MediaFormat[]): void {
  const prefs = new Map<string, number>();
  const byId = new Map(rawFormats.map((r) => [str(r.format_id) ?? '', r]));
  let maxPref = Number.NEGATIVE_INFINITY;
  for (const f of formats) {
    if (f.kind === 'video' || f.kind === 'image') continue;
    const raw = byId.get(f.id);
    const language = str(raw?.language);
    if (!language) continue;
    const pref = num(raw?.language_preference) ?? 0;
    prefs.set(f.id, pref);
    maxPref = Math.max(maxPref, pref);
  }
  for (const f of formats) {
    if (f.kind === 'video' || f.kind === 'image') continue;
    const raw = byId.get(f.id);
    const language = str(raw?.language);
    if (!language) continue;
    const track: AudioTrack = {
      id: language,
      name: audioTrackName(f.note, language),
      isDefault: (prefs.get(f.id) ?? 0) >= maxPref,
    };
    f.audioTrack = track;
  }
}

function normalizeThumbnails(raw: RawInfo): Thumbnail[] {
  const list = arr(raw.thumbnails)
    .map((t) => rec(t))
    .filter((t): t is Record<string, unknown> => Boolean(t && str(t.url)))
    .map((t) => ({
      url: t.url as string,
      width: num(t.width) ?? 0,
      height: num(t.height) ?? 0,
      preference: num(t.preference) ?? 0,
    }));
  const single = str(raw.thumbnail);
  if (single && !list.some((t) => t.url === single))
    list.push({ url: single, width: 0, height: 0, preference: -99 });
  // Best first: explicit preference, then pixel area.
  list.sort((a, b) => b.preference - a.preference || b.width * b.height - a.width * a.height);
  return list.map(({ url, width, height }) => ({ url, width, height }));
}

function normalizeChapters(raw: RawInfo): Chapter[] {
  return arr(raw.chapters)
    .map((c) => rec(c))
    .filter((c): c is Record<string, unknown> => Boolean(c && num(c.start_time) !== undefined))
    .map((c) => {
      const chapter: Chapter = { title: str(c.title) ?? 'Chapter', startSec: c.start_time as number };
      const end = num(c.end_time);
      if (end !== undefined) chapter.endSec = end;
      return chapter;
    });
}

function normalizeSubtitles(raw: RawInfo): SubtitleTrack[] {
  const out: SubtitleTrack[] = [];
  for (const [field, auto] of [
    ['subtitles', false],
    ['automatic_captions', true],
  ] as const) {
    for (const [lang, tracks] of Object.entries(rec(raw[field]) ?? {})) {
      if (lang === 'live_chat') continue;
      const list = arr(tracks)
        .map((t) => rec(t))
        .filter((t): t is Record<string, unknown> => Boolean(t));
      if (list.length === 0) continue;
      const track: SubtitleTrack = {
        lang,
        formats: [...new Set(list.map((t) => str(t.ext)).filter((e): e is string => Boolean(e)))],
        auto,
      };
      const name = list.map((t) => str(t.name)).find(Boolean);
      if (name) track.name = name;
      out.push(track);
    }
  }
  return out;
}

function uploadDate(raw: RawInfo): string | undefined {
  const timestamp = num(raw.timestamp) ?? num(raw.release_timestamp);
  if (timestamp) return new Date(timestamp * 1000).toISOString();
  const date = str(raw.upload_date) ?? str(raw.release_date);
  const match = date ? /^(\d{4})(\d{2})(\d{2})$/.exec(date) : undefined;
  return match ? `${match[1]}-${match[2]}-${match[3]}T00:00:00Z` : undefined;
}

export function normalizeVideo(raw: RawInfo): Omit<VideoInfo, 'qualities' | 'audioQualities'> {
  const type = str(raw._type) ?? 'video';
  if (type !== 'video' && type !== 'url_transparent') {
    throw new ExtractorError(`Expected a video but yt-dlp returned a ${type}.`);
  }
  const id = str(raw.id);
  if (!id) throw new ExtractorError('yt-dlp returned no video id.');

  const rawFormats = arr(raw.formats)
    .map((f) => rec(f))
    .filter((f): f is RawInfo => Boolean(f));
  // Sites with a single direct file return the format fields at the top level only.
  const sources =
    rawFormats.length > 0
      ? rawFormats
      : str(raw.url)
        ? [{ ...raw, format_id: str(raw.format_id) ?? 'default' }]
        : [];
  const formats = sources.map(normalizeFormat).filter((f): f is MediaFormat => Boolean(f));
  attachAudioTracks(sources, formats);

  const liveStatus = str(raw.live_status);
  const durationSec = num(raw.duration) ?? 0;
  const info: Omit<VideoInfo, 'qualities' | 'audioQualities'> = {
    id,
    url: str(raw.webpage_url) ?? str(raw.original_url) ?? str(raw.url) ?? '',
    title: str(raw.title) ?? str(raw.fulltitle) ?? id,
    author: str(raw.uploader) ?? str(raw.channel) ?? str(raw.creator) ?? str(raw.artist) ?? '',
    description: str(raw.description) ?? '',
    durationSec,
    keywords: arr(raw.tags).filter((t): t is string => typeof t === 'string'),
    thumbnails: normalizeThumbnails(raw),
    isLive: raw.is_live === true || liveStatus === 'is_live',
    isUpcoming: liveStatus === 'is_upcoming',
    chapters: normalizeChapters(raw),
    subtitles: normalizeSubtitles(raw),
    formats,
    extractor: (str(raw.extractor_key) ?? str(raw.extractor) ?? 'generic').toLowerCase(),
  };
  if (isPicturePage(raw, formats.length, info.thumbnails.length, durationSec, info.isLive, info.isUpcoming)) {
    info.pictureOnly = true;
  }
  const channelId = str(raw.channel_id) ?? str(raw.uploader_id);
  if (channelId) info.channelId = channelId;
  const channelUrl = str(raw.channel_url) ?? str(raw.uploader_url);
  if (channelUrl) info.channelUrl = channelUrl;
  const views = num(raw.view_count);
  if (views !== undefined) info.viewCount = views;
  const likes = num(raw.like_count);
  if (likes !== undefined) info.likeCount = likes;
  const date = uploadDate(raw);
  if (date) info.uploadDate = date;
  const categories = arr(raw.categories).filter((c): c is string => typeof c === 'string');
  if (categories.length) info.categories = categories;
  const age = num(raw.age_limit);
  if (age !== undefined) info.ageLimit = age;
  const availability = str(raw.availability);
  if (availability) info.availability = availability;
  return info;
}

function entryUrl(entry: RawInfo): string | undefined {
  const direct = str(entry.url) ?? str(entry.webpage_url) ?? str(entry.original_url);
  if (direct && /^[a-z][a-z0-9+.-]*:\/\//i.test(direct)) return direct;
  const key = (str(entry.ie_key) ?? str(entry.extractor_key) ?? '').toLowerCase();
  const id = str(entry.id) ?? direct;
  if (key === 'youtube' && id) return `https://www.youtube.com/watch?v=${id}`;
  return undefined;
}

function collectEntries(raw: RawInfo, into: Map<string, PlaylistEntry>, depth = 0): void {
  for (const item of arr(raw.entries)) {
    const entry = rec(item);
    if (!entry) continue;
    if (Array.isArray(entry.entries) && depth < 4) {
      collectEntries(entry, into, depth + 1);
      continue;
    }
    const url = entryUrl(entry);
    if (!url) continue;
    const id = str(entry.id) ?? url;
    if (into.has(url)) continue;
    const out: PlaylistEntry = { id, url, title: str(entry.title) ?? id };
    const author = str(entry.uploader) ?? str(entry.channel) ?? str(entry.creator);
    if (author) out.author = author;
    const duration = num(entry.duration);
    if (duration !== undefined) out.durationSec = duration;
    into.set(url, out);
  }
}

/** Availability values that mean "you may not watch this", which is not the same as "there is nothing to watch". */
const RESTRICTED = new Set(['private', 'premium_only', 'subscriber_only', 'needs_auth']);

/**
 * A page with pictures and nothing to play: no formats, no duration, not a live stream, not DRM-protected and not
 * restricted. (A members-only or DRM video also has no usable formats, so those are excluded on purpose.)
 */
function isPicturePage(
  raw: RawInfo,
  formatCount: number,
  thumbnailCount: number,
  durationSec: number,
  isLive: boolean,
  isUpcoming: boolean,
): boolean {
  if (formatCount > 0 || thumbnailCount === 0 || durationSec > 0 || isLive || isUpcoming) return false;
  // A YouTube video is never a picture post. With no formats and no duration every player client failed (bot check,
  // login wall, ...), which yt-dlp only prints as a warning when asked to ignore missing formats.
  if ((str(raw.extractor_key) ?? str(raw.extractor) ?? '').toLowerCase() === 'youtube') return false;
  const availability = str(raw.availability);
  if (availability && RESTRICTED.has(availability)) return false;
  return !arr(raw.formats).some((f) => {
    const format = rec(f);
    return format?.has_drm === true || format?._has_drm === true;
  });
}

/** An item of an already-opened post that holds a picture only (no formats, no duration, has thumbnails). */
function isPictureEntry(entry: unknown): boolean {
  const raw = rec(entry);
  if (!raw) return false;
  const type = str(raw._type);
  if ((type && type !== 'video') || str(raw.url)) return false;
  return arr(raw.formats).length === 0 && !num(raw.duration) && arr(raw.thumbnails).length > 0;
}

export function normalizePlaylist(raw: RawInfo): PlaylistInfo {
  const entries = new Map<string, PlaylistEntry>();
  collectEntries(raw, entries);
  const id = str(raw.id) ?? str(raw.webpage_url) ?? 'playlist';
  const playlist: PlaylistInfo = {
    id,
    title: str(raw.title) ?? id,
    entries: [...entries.values()],
  };
  const url = str(raw.webpage_url) ?? str(raw.original_url);
  if (url) playlist.url = url;
  const author = str(raw.uploader) ?? str(raw.channel) ?? str(raw.creator);
  if (author) playlist.author = author;
  const extractor = str(raw.extractor_key) ?? str(raw.extractor);
  if (extractor) playlist.extractor = extractor.toLowerCase();
  if (arr(raw.entries).some(isPictureEntry)) playlist.hasPictures = true;
  return playlist;
}

export function isPlaylistInfo(raw: RawInfo): boolean {
  const type = str(raw._type);
  return type === 'playlist' || type === 'multi_video' || Array.isArray(raw.entries);
}
