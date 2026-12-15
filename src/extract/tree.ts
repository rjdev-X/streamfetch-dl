/** One playable thing: a video, a track, a clip, a stream. */
export interface MediaLeaf {
  kind: 'media';
  id: string;
  url: string;
  title: string;
  author?: string;
  durationSec?: number;
  thumbnail?: string;
  isLive?: boolean;
  uploadDate?: string;
}

export type GroupType =
  'playlist' | 'channel' | 'tab' | 'album' | 'user' | 'series' | 'search' | 'collection';

/** Anything that contains other things: playlists, channels and their tabs, albums, user pages, seasons, search results. */
export interface MediaGroup {
  kind: 'group';
  type: GroupType;
  id: string;
  url?: string;
  title: string;
  author?: string;
  extractor?: string;
  description?: string;
  thumbnail?: string;
  /** How many items the site says it has (can be larger than what was listed). */
  count?: number;
  /** False when this is only a link to a group that was not opened (raise `depth` to open it). */
  loaded: boolean;
  entries: MediaNode[];
}

export type MediaNode = MediaLeaf | MediaGroup;

export interface ExtractTree {
  root: MediaNode;
  totals: { media: number; groups: number };
}

type Raw = Record<string, unknown>;

const rec = (v: unknown): Raw | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const numeric = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const MAX_DEPTH = 6;

const TAB_NAMES = new Set([
  'videos',
  'shorts',
  'streams',
  'live',
  'playlists',
  'releases',
  'podcasts',
  'featured',
  'courses',
  'community',
  'search',
  'albums',
  'tracks',
  'popular',
  'reposts',
]);

function absoluteUrl(entry: Raw): string | undefined {
  const direct = str(entry['url']) ?? str(entry['webpage_url']) ?? str(entry['original_url']);
  if (direct && /^[a-z][a-z0-9+.-]*:\/\//i.test(direct)) return direct;
  const key = (str(entry['ie_key']) ?? str(entry['extractor_key']) ?? '').toLowerCase();
  const id = str(entry['id']) ?? direct;
  if (key === 'youtube' && id) return `https://www.youtube.com/watch?v=${id}`;
  return undefined;
}

function classify(raw: Raw): GroupType {
  const extractor =
    `${str(raw['extractor_key']) ?? ''} ${str(raw['ie_key']) ?? ''} ${str(raw['extractor']) ?? ''}`.toLowerCase();
  const basename = str(raw['webpage_url_basename'])?.toLowerCase();
  const link = str(raw['webpage_url']) ?? str(raw['url']) ?? '';
  if (/search/.test(extractor)) return 'search';
  if (basename && TAB_NAMES.has(basename) && /tab/.test(extractor)) return 'tab';
  if (str(raw['channel_id']) && str(raw['id']) === str(raw['channel_id'])) return 'channel';
  if (/channel/.test(extractor)) return 'channel';
  if (str(raw['album']) || /album/.test(extractor)) return 'album';
  if (/(user|profile|account|artist)/.test(extractor)) return 'user';
  if (/(series|season|show|course)/.test(extractor)) return 'series';
  if (/(playlist|set|list)/.test(extractor) || /[?&]list=|\/playlist\b/.test(link)) return 'playlist';
  if (/\/channel\/|\/@[^/]+\/?$|\/c\/|\/user\//.test(link)) return 'channel';
  return 'collection';
}

/** Entries that are only a pointer to another group (`_type: url` with a playlist/channel extractor). */
function isGroupLink(entry: Raw): boolean {
  if (Array.isArray(entry['entries'])) return false;
  const key = (str(entry['ie_key']) ?? str(entry['extractor_key']) ?? '').toLowerCase();
  const url = str(entry['url']) ?? '';
  return (
    /(tab|playlist|album|channel|user|series|season|show|profile|artist|set)$/.test(key) ||
    /[?&]list=|\/playlist\b|\/channel\/|\/@[^/]+\/?$/.test(url)
  );
}

const thumbnailOf = (raw: Raw): string | undefined => {
  const direct = str(raw['thumbnail']);
  if (direct) return direct;
  const list = Array.isArray(raw['thumbnails']) ? raw['thumbnails'] : [];
  return str(rec(list.at(-1))?.['url']);
};

function toLeaf(entry: Raw, url: string): MediaLeaf {
  const id = str(entry['id']) ?? url;
  const leaf: MediaLeaf = { kind: 'media', id, url, title: str(entry['title']) ?? id };
  const author = str(entry['uploader']) ?? str(entry['channel']) ?? str(entry['creator']);
  if (author) leaf.author = author;
  const duration = numeric(entry['duration']);
  if (duration !== undefined) leaf.durationSec = duration;
  const thumbnail = thumbnailOf(entry);
  if (thumbnail) leaf.thumbnail = thumbnail;
  if (entry['is_live'] === true || entry['live_status'] === 'is_live') leaf.isLive = true;
  const date = str(entry['upload_date']);
  if (date) leaf.uploadDate = date;
  return leaf;
}

function toGroup(raw: Raw, loaded: boolean, depth: number): MediaGroup {
  const url = str(raw['webpage_url']) ?? str(raw['original_url']) ?? absoluteUrl(raw);
  const id = str(raw['id']) ?? url ?? 'group';
  const group: MediaGroup = {
    kind: 'group',
    type: classify(raw),
    id,
    title: str(raw['title']) ?? id,
    loaded,
    entries: [],
  };
  if (url) group.url = url;
  const author = str(raw['uploader']) ?? str(raw['channel']) ?? str(raw['creator']);
  if (author) group.author = author;
  const extractor = str(raw['extractor_key']) ?? str(raw['ie_key']) ?? str(raw['extractor']);
  if (extractor) group.extractor = extractor.toLowerCase();
  const description = str(raw['description']);
  if (description) group.description = description.slice(0, 500);
  const thumbnail = thumbnailOf(raw);
  if (thumbnail) group.thumbnail = thumbnail;
  const count = numeric(raw['playlist_count']);
  if (count !== undefined) group.count = count;
  if (loaded) {
    const seen = new Set<string>();
    for (const item of Array.isArray(raw['entries']) ? raw['entries'] : []) {
      const entry = rec(item);
      if (!entry) continue;
      const node = depth < MAX_DEPTH ? nodeFrom(entry, depth + 1) : undefined;
      if (!node) continue;
      const key = node.url ?? node.id;
      if (seen.has(key)) continue;
      seen.add(key);
      group.entries.push(node);
    }
  }
  return group;
}

function nodeFrom(entry: Raw, depth: number): MediaNode | undefined {
  if (Array.isArray(entry['entries'])) return toGroup(entry, true, depth);
  const url = absoluteUrl(entry);
  if (!url) return undefined;
  return isGroupLink(entry) ? toGroup(entry, false, depth) : toLeaf(entry, url);
}

/** Turn yt-dlp's (flat) info dict into a tree of videos and groups. A single video becomes one leaf. */
export function buildTree(raw: Raw): ExtractTree {
  const root: MediaNode = Array.isArray(raw['entries'])
    ? toGroup(raw, true, 0)
    : toLeaf(
        raw,
        str(raw['webpage_url']) ?? str(raw['original_url']) ?? str(raw['url']) ?? str(raw['id']) ?? '',
      );
  return { root, totals: countNodes(root) };
}

export function countNodes(node: MediaNode): { media: number; groups: number } {
  if (node.kind === 'media') return { media: 1, groups: 0 };
  return node.entries.reduce(
    (sum, child) => {
      const c = countNodes(child);
      return { media: sum.media + c.media, groups: sum.groups + c.groups };
    },
    { media: 0, groups: 1 },
  );
}

/** Every playable item below a node, in order. */
export function flattenMedia(node: MediaNode): MediaLeaf[] {
  if (node.kind === 'media') return [node];
  return node.entries.flatMap(flattenMedia);
}

/** Groups that are only links so far (to open them, extract their `url`). */
export function unloadedGroups(node: MediaNode): MediaGroup[] {
  if (node.kind === 'media') return [];
  return [...(node.loaded ? [] : [node]), ...node.entries.flatMap(unloadedGroups)];
}
