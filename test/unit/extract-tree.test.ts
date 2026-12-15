import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTree, countNodes, flattenMedia, unloadedGroups } from '../../src/extract/tree.js';
import { StreamFetch } from '../../src/StreamFetch.js';
import { isWindows } from '../helpers/fake-ytdlp.js';

const video = (id: string, extra: Record<string, unknown> = {}) => ({
  _type: 'url',
  ie_key: 'Youtube',
  id,
  url: `https://www.youtube.com/watch?v=${id}`,
  title: `Video ${id}`,
  duration: 90,
  uploader: 'Chan',
  ...extra,
});

const channel = {
  _type: 'playlist',
  id: 'UC123',
  channel_id: 'UC123',
  title: 'Chan',
  uploader: 'Chan',
  extractor_key: 'YoutubeTab',
  webpage_url: 'https://www.youtube.com/@chan',
  entries: [
    {
      _type: 'playlist',
      id: 'UC123',
      title: 'Chan - Videos',
      extractor_key: 'YoutubeTab',
      webpage_url_basename: 'videos',
      webpage_url: 'https://www.youtube.com/@chan/videos',
      entries: [video('a1'), video('a2'), video('a1')],
    },
    {
      _type: 'playlist',
      id: 'UC123',
      title: 'Chan - Playlists',
      extractor_key: 'YoutubeTab',
      webpage_url_basename: 'playlists',
      webpage_url: 'https://www.youtube.com/@chan/playlists',
      entries: [
        {
          _type: 'url',
          ie_key: 'YoutubeTab',
          id: 'PL1',
          title: 'Best of',
          url: 'https://www.youtube.com/playlist?list=PL1',
        },
      ],
    },
  ],
};

describe('buildTree', () => {
  it('turns a single video into one item', () => {
    const tree = buildTree({
      id: 'x',
      title: 'Solo',
      webpage_url: 'https://site.test/v/x',
      duration: 12,
      thumbnail: 'https://t/x.jpg',
    });
    expect(tree.root).toMatchObject({
      kind: 'media',
      id: 'x',
      title: 'Solo',
      durationSec: 12,
      thumbnail: 'https://t/x.jpg',
    });
    expect(tree.totals).toEqual({ media: 1, groups: 0 });
  });

  it('keeps channels, their tabs and linked playlists apart and drops duplicates', () => {
    const tree = buildTree(channel);
    expect(tree.root).toMatchObject({ kind: 'group', type: 'channel', loaded: true });
    if (tree.root.kind !== 'group') throw new Error('expected a group');
    const [videos, playlists] = tree.root.entries;
    expect(videos).toMatchObject({ kind: 'group', type: 'tab', title: 'Chan - Videos' });
    expect(videos?.kind === 'group' && videos.entries.map((e) => e.id)).toEqual(['a1', 'a2']);
    expect(playlists).toMatchObject({ kind: 'group', type: 'tab' });
    const link = playlists?.kind === 'group' ? playlists.entries[0] : undefined;
    expect(link).toMatchObject({
      kind: 'group',
      type: 'playlist',
      loaded: false,
      url: 'https://www.youtube.com/playlist?list=PL1',
    });
    expect(tree.totals).toEqual({ media: 2, groups: 4 });
    expect(flattenMedia(tree.root).map((m) => m.id)).toEqual(['a1', 'a2']);
    expect(unloadedGroups(tree.root).map((g) => g.id)).toEqual(['PL1']);
  });

  it('recognises albums, search results and counts', () => {
    expect(
      buildTree({
        _type: 'playlist',
        id: 'al',
        title: 'LP',
        album: 'LP',
        extractor_key: 'BandcampAlbum',
        playlist_count: 9,
        entries: [video('t1')],
      }).root,
    ).toMatchObject({ type: 'album', count: 9 });
    expect(
      buildTree({ _type: 'playlist', id: 'q', title: 'q', extractor_key: 'YoutubeSearch', entries: [] }).root,
    ).toMatchObject({ type: 'search' });
  });

  it('ignores entries without a usable link and stops at a sane depth', () => {
    let deep: Record<string, unknown> = { _type: 'playlist', id: 'leaf', entries: [video('end')] };
    for (let i = 0; i < 12; i++) deep = { _type: 'playlist', id: `g${i}`, entries: [deep] };
    const tree = buildTree({ ...deep, entries: [...(deep.entries as unknown[]), { id: 'nourl' }] });
    expect(countNodes(tree.root).groups).toBeLessThanOrEqual(8);
  });
});

describe.skipIf(isWindows)('StreamFetch.extract', () => {
  let dir: string;
  let ytdlp: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'streamfetch-extract-'));
    ytdlp = path.join(dir, 'yt-dlp');
    const playlist = {
      _type: 'playlist',
      id: 'PL1',
      title: 'Best of',
      extractor_key: 'YoutubeTab',
      webpage_url: 'https://www.youtube.com/playlist?list=PL1',
      entries: [video('p1'), video('p2')],
    };
    await writeFile(
      ytdlp,
      `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2026.11.23'); process.exit(0); }
require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'calls.log'))}, JSON.stringify(argv) + '\\n');
const url = argv[argv.length - 1];
if (url.includes('list=PL1')) { process.stdout.write(${JSON.stringify(JSON.stringify(playlist))}); process.exit(0); }
process.stdout.write(${JSON.stringify(JSON.stringify(channel))});`,
    );
    await chmod(ytdlp, 0o755);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const make = () =>
    new StreamFetch({ ytdlpPath: ytdlp, cacheDir: false, cookiesUrl: false, ytdlpAutoUpdate: false });

  it('lists the structure without opening linked groups by default', async () => {
    const yt = make();
    const tree = await yt.extract('https://www.youtube.com/@chan');
    expect(tree.totals).toEqual({ media: 2, groups: 4 });
    expect(unloadedGroups(tree.root)).toHaveLength(1);
    await yt.close();
  });

  it('opens linked groups when asked for more depth', async () => {
    const yt = make();
    const tree = await yt.extract('https://www.youtube.com/@chan', { depth: 1 });
    expect(unloadedGroups(tree.root)).toHaveLength(0);
    expect(flattenMedia(tree.root).map((m) => m.id)).toEqual(['a1', 'a2', 'p1', 'p2']);
    await yt.close();
  });
});
