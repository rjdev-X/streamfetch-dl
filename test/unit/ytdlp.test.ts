import { describe, expect, it } from 'vitest';
import { headerToNetscape, ensureNetscapeHeader } from '../../src/utils/cookies.js';
import { isSearchInput, normalizeInput } from '../../src/utils/url.js';
import { buildBaseArgs, buildExtractorArgs, normalizePoToken } from '../../src/ytdlp/args.js';
import { parseProgressLine, singleFormatInfo, templateEscape } from '../../src/ytdlp/download.js';
import { searchExpression } from '../../src/ytdlp/extractor.js';
import { classifyFailure, errorMessage, isStaleStreamFailure } from '../../src/ytdlp/failures.js';
import { normalizeFormat, normalizePlaylist, normalizeVideo } from '../../src/ytdlp/normalize.js';
import { releaseAsset, versionDate } from '../../src/ytdlp/platform.js';
import { configQuote } from '../../src/ytdlp/secrets.js';
import { buildAudioQualities, buildQualities } from '../../src/selector/qualities.js';
import { selectFormats, type VideoPlan } from '../../src/selector/select.js';

const fmt = (o: Record<string, unknown>) => ({
  protocol: 'https',
  url: `https://cdn/${String(o.format_id)}`,
  ...o,
});

/** Shaped like real `yt-dlp -J` output for a YouTube video offering 8K, HDR, 120 fps and several languages. */
const YOUTUBE_RAW = {
  id: 'dQw4w9WgXcQ',
  title: 'Rick Astley - Never Gonna Give You Up',
  webpage_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  extractor_key: 'Youtube',
  uploader: 'Rick Astley',
  channel_id: 'UCuAXFkgsw1L7xaCfnd5JJOw',
  duration: 213,
  view_count: 1_500_000_000,
  upload_date: '20091025',
  tags: ['rick', 'astley'],
  age_limit: 0,
  thumbnails: [
    { url: 'https://i.ytimg.com/vi/x/default.jpg', width: 120, height: 90, preference: -10 },
    { url: 'https://i.ytimg.com/vi/x/maxresdefault.jpg', width: 1280, height: 720, preference: 0 },
  ],
  chapters: [{ title: 'Intro', start_time: 0, end_time: 10 }],
  subtitles: { en: [{ ext: 'vtt', name: 'English' }, { ext: 'srt' }] },
  automatic_captions: { de: [{ ext: 'vtt' }], live_chat: [{ ext: 'json' }] },
  formats: [
    { format_id: 'sb0', ext: 'mhtml', protocol: 'mhtml', vcodec: 'none', acodec: 'none', url: 'https://sb' },
    fmt({
      format_id: '702',
      ext: 'mp4',
      vcodec: 'av01.0.17M.08',
      acodec: 'none',
      width: 7680,
      height: 4320,
      fps: 30,
      tbr: 40000,
      dynamic_range: 'SDR',
      format_note: '4320p',
    }),
    fmt({
      format_id: '701',
      ext: 'mp4',
      vcodec: 'av01.0.12M.10',
      acodec: 'none',
      width: 3840,
      height: 2160,
      fps: 60,
      tbr: 16000,
      dynamic_range: 'HDR10',
      format_note: '2160p60 HDR',
    }),
    fmt({
      format_id: '335',
      ext: 'webm',
      vcodec: 'vp09.02.51.10.01.09.16.09.00',
      acodec: 'none',
      width: 1920,
      height: 1080,
      fps: 120,
      tbr: 9000,
      dynamic_range: 'HLG',
      format_note: '1080p120 HDR',
    }),
    fmt({
      format_id: '137',
      ext: 'mp4',
      vcodec: 'avc1.640028',
      acodec: 'none',
      width: 1920,
      height: 1080,
      fps: 30,
      tbr: 3500,
      filesize: 25_000_000,
      dynamic_range: 'SDR',
      format_note: '1080p',
    }),
    fmt({
      format_id: '18',
      ext: 'mp4',
      vcodec: 'avc1.42001E',
      acodec: 'mp4a.40.2',
      width: 640,
      height: 360,
      fps: 30,
      tbr: 450,
    }),
    fmt({
      format_id: '140-0',
      ext: 'm4a',
      vcodec: 'none',
      acodec: 'mp4a.40.2',
      abr: 129,
      tbr: 129,
      asr: 44100,
      language: 'en-US',
      language_preference: 10,
      format_note: 'English (United States) original (default), medium',
    }),
    fmt({
      format_id: '140-1',
      ext: 'm4a',
      vcodec: 'none',
      acodec: 'mp4a.40.2',
      abr: 129,
      tbr: 129,
      language: 'de',
      language_preference: -1,
      format_note: 'German, medium',
    }),
    fmt({
      format_id: '251-drc',
      ext: 'webm',
      vcodec: 'none',
      acodec: 'opus',
      abr: 130,
      tbr: 130,
      format_note: 'medium, DRC',
    }),
    fmt({ format_id: 'drm1', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, has_drm: true }),
  ],
};

describe('normalizeVideo — YouTube-shaped info', () => {
  const info = normalizeVideo(YOUTUBE_RAW);

  it('maps the basics', () => {
    expect(info).toMatchObject({
      id: 'dQw4w9WgXcQ',
      title: 'Rick Astley - Never Gonna Give You Up',
      author: 'Rick Astley',
      durationSec: 213,
      extractor: 'youtube',
      channelId: 'UCuAXFkgsw1L7xaCfnd5JJOw',
      uploadDate: '2009-10-25T00:00:00Z',
      isLive: false,
    });
    expect(info.thumbnails[0]?.url).toContain('maxresdefault');
    expect(info.chapters).toEqual([{ title: 'Intro', startSec: 0, endSec: 10 }]);
  });

  it('drops DRM and storyboard formats', () => {
    const ids = info.formats.map((f) => f.id);
    expect(ids).not.toContain('drm1');
    expect(ids).not.toContain('sb0');
  });

  it('keeps 8K, HDR and high-fps streams with their dynamic range', () => {
    const by = Object.fromEntries(info.formats.map((f) => [f.id, f]));
    expect(by['702']).toMatchObject({ height: 4320, qualityLabel: '4320p' });
    expect(by['702']?.hdr).toBeUndefined();
    expect(by['701']).toMatchObject({ qualityLabel: '2160p60 HDR10', dynamicRange: 'HDR10', hdr: true });
    expect(by['335']).toMatchObject({ qualityLabel: '1080p120 HLG', dynamicRange: 'HLG', fps: 120 });
    expect(by['137']).toMatchObject({ itag: 137, kind: 'video', contentLength: 25_000_000 });
    expect(by['18']?.kind).toBe('muxed');
  });

  it('marks audio tracks, default language and DRC', () => {
    const by = Object.fromEntries(info.formats.map((f) => [f.id, f]));
    expect(by['140-0']?.audioTrack).toEqual({
      id: 'en-US',
      name: 'English (United States) original',
      isDefault: true,
    });
    expect(by['140-1']?.audioTrack).toMatchObject({ id: 'de', isDefault: false });
    expect(by['251-drc']?.isDrc).toBe(true);
    expect(by['140-0']?.container).toBe('m4a');
  });

  it('lists subtitles and skips live chat', () => {
    expect(info.subtitles).toEqual([
      { lang: 'en', name: 'English', formats: ['vtt', 'srt'], auto: false },
      { lang: 'de', formats: ['vtt'], auto: true },
    ]);
  });

  it('feeds the selector: best is 8K, HDR and fps are selectable', () => {
    const formats = info.formats;
    const qualities = buildQualities(formats, 213).map((q) => q.label);
    expect(qualities).toEqual(['4320p', '2160p60 HDR10', '1080p120 HLG', '1080p', '360p']);
    expect((selectFormats(formats, { type: 'video' }) as VideoPlan).video.id).toBe('702');
    expect(
      (selectFormats(formats, { type: 'video', quality: '1080p120', hdr: true }) as VideoPlan).video.id,
    ).toBe('335');
    const audio = buildAudioQualities(formats, 213);
    expect(audio[0]?.id).toBe('140-0');
  });
});

describe('normalizeFormat — other sites', () => {
  it('treats an unknown-codec file as muxed and an audio extension as audio', () => {
    expect(normalizeFormat({ format_id: 'mp4', ext: 'mp4', url: 'https://x/a.mp4' })?.kind).toBe('muxed');
    expect(normalizeFormat({ format_id: 'mp3', ext: 'mp3', url: 'https://x/a.mp3' })?.kind).toBe('audio');
  });

  it('keeps HLS and DASH protocol info and header requirements', () => {
    const f = normalizeFormat({
      format_id: 'hls-720',
      ext: 'mp4',
      protocol: 'm3u8_native',
      manifest_url: 'https://x/m.m3u8',
      vcodec: 'avc1.4d401f',
      acodec: 'mp4a.40.2',
      height: 720,
      width: 1280,
      http_headers: { Referer: 'https://x/' },
    });
    expect(f).toMatchObject({
      protocol: 'm3u8_native',
      url: 'https://x/m.m3u8',
      kind: 'muxed',
      httpHeaders: { Referer: 'https://x/' },
    });
  });

  it('labels widescreen films by the site label, not the cropped height', () => {
    const f = normalizeFormat({
      format_id: 'w',
      ext: 'mp4',
      vcodec: 'avc1',
      acodec: 'none',
      width: 1920,
      height: 804,
      format_note: '1080p',
    });
    expect(f?.qualityLabel).toBe('1080p');
  });

  it('handles a single-file page whose format fields are at the top level', () => {
    const info = normalizeVideo({
      id: 'p',
      title: 'T',
      url: 'https://x/p.mp4',
      ext: 'mp4',
      webpage_url: 'https://x/p',
    });
    expect(info.formats).toHaveLength(1);
    expect(info.extractor).toBe('generic');
  });

  it('reports live and upcoming state', () => {
    expect(normalizeVideo({ id: 'l', is_live: true, formats: [] }).isLive).toBe(true);
    expect(normalizeVideo({ id: 'u', live_status: 'is_upcoming', formats: [] }).isUpcoming).toBe(true);
  });

  it('rejects playlists passed as videos', () => {
    expect(() => normalizeVideo({ _type: 'playlist', id: 'x' })).toThrow(/playlist/);
  });
});

describe('normalizePlaylist', () => {
  it('flattens channel tabs, builds YouTube URLs and removes duplicates', () => {
    const list = normalizePlaylist({
      _type: 'playlist',
      id: 'UC1',
      title: 'Chan',
      uploader: 'Me',
      entries: [
        {
          _type: 'playlist',
          entries: [
            {
              id: 'aaaaaaaaaaa',
              ie_key: 'Youtube',
              title: 'A',
              duration: 60,
              url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
            },
          ],
        },
        {
          id: 'aaaaaaaaaaa',
          ie_key: 'Youtube',
          title: 'A again',
          url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
        },
        { id: 'bbbbbbbbbbb', ie_key: 'Youtube', title: 'B' },
        { id: 'x', title: 'no url' },
      ],
    });
    expect(list.entries.map((e) => e.url)).toEqual([
      'https://www.youtube.com/watch?v=aaaaaaaaaaa',
      'https://www.youtube.com/watch?v=bbbbbbbbbbb',
    ]);
    expect(list.entries[0]).toMatchObject({ durationSec: 60, title: 'A' });
    expect(list.author).toBe('Me');
  });
});

describe('failure classification', () => {
  it.each([
    ['ERROR: [generic] Unsupported URL: https://x.y/z', 'UNSUPPORTED_URL'],
    ["ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies", 'BOT_CHECK'],
    ['ERROR: [youtube] abc: Sign in to confirm your age', 'AGE_RESTRICTED'],
    ["ERROR: [youtube] abc: Private video. Sign in if you've been granted access", 'PRIVATE_VIDEO'],
    ['ERROR: [youtube] abc: Join this channel to get access to members-only content', 'MEMBERS_ONLY'],
    [
      'ERROR: [youtube] abc: The uploader has not made this video available in your country',
      'REGION_BLOCKED',
    ],
    ['ERROR: [youtube] abc: Video unavailable', 'VIDEO_UNAVAILABLE'],
    ['ERROR: unable to download video data: HTTP Error 429: Too Many Requests', 'RATE_LIMITED'],
    ['ERROR: [vimeo] 1: This video requires a password', 'AUTH_REQUIRED'],
    ['ERROR: [youtube] abc: Requested format is not available. Use --list-formats', 'NO_SUITABLE_FORMAT'],
    ['ERROR: [youtube] abc: This video is DRM protected', 'DRM_PROTECTED'],
    ['ERROR: [youtube] abc: Premieres in 2 hours', 'LIVE_STREAM'],
    ['ERROR: ffprobe and ffmpeg not found. Please install', 'FFMPEG_NOT_FOUND'],
    [
      'ERROR: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>',
      'NETWORK',
    ],
    ['ERROR: something odd happened', 'EXTRACTOR'],
    [
      'Usage: yt-dlp [OPTIONS] URL [URL...]\n\nyt-dlp: error: invalid rate limit specified',
      'INVALID_ARGUMENT',
    ],
    ['yt-dlp: error: unsupported browser specified for cookies: "bogus"', 'INVALID_ARGUMENT'],
    ['gallery-dl: error: unrecognized arguments: --nope', 'INVALID_ARGUMENT'],
  ])('%s → %s', (stderr, code) => {
    expect(classifyFailure(stderr, 'extract').code).toBe(code);
  });

  it('uses the download fallback code and flags stale URLs', () => {
    const stderr = 'ERROR: unable to download video data: HTTP Error 403: Forbidden';
    expect(isStaleStreamFailure(stderr)).toBe(true);
    const error = classifyFailure(stderr, 'download');
    expect((error.details as { stale: boolean }).stale).toBe(true);
    expect(classifyFailure('ERROR: weird', 'download').code).toBe('YTDLP_FAILED');
  });

  it('extracts the last error line without colour codes', () => {
    expect(errorMessage('WARNING: a\n\u001b[0;31mERROR:\u001b[0m [site] id: boom')).toContain('boom');
  });
});

describe('input and engine arguments', () => {
  it('normalizes input: ids, playlists, searches, URLs and bare domains', () => {
    expect(normalizeInput('dQw4w9WgXcQ')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(normalizeInput('PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf')).toBe(
      'https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf',
    );
    expect(normalizeInput('ytsearch5:lofi beats')).toBe('ytsearch5:lofi beats');
    expect(normalizeInput('https://vimeo.com/1')).toBe('https://vimeo.com/1');
    expect(normalizeInput('vimeo.com/1')).toBe('https://vimeo.com/1');
    expect(isSearchInput('scsearch3:x')).toBe(true);
    expect(() => normalizeInput('  ')).toThrow();
    expect(() => normalizeInput('not a url')).toThrow(/valid media URL/);
  });

  it('builds extractor args, merging shortcuts', () => {
    expect(
      buildExtractorArgs({
        clients: ['tv', 'web'],
        poToken: 'abc',
        visitorData: 'vd',
        lang: 'en',
        extractorArgs: { vimeo: { x: ['a', 'b'] } },
      }),
    ).toEqual([
      '--extractor-args',
      'vimeo:x=a,b',
      '--extractor-args',
      'youtube:player_client=tv,web;po_token=web.gvs+abc;visitor_data=vd;lang=en',
    ]);
    expect(normalizePoToken('mweb.gvs+zzz')).toBe('mweb.gvs+zzz');
  });

  it('puts config handling first and keeps credentials out of argv', () => {
    const args = buildBaseArgs({
      secretConfig: '/tmp/s.conf',
      cookieFile: '/tmp/c.txt',
      proxy: 'socks5://h:1',
      cacheDir: '/c',
      jsRuntime: 'node:/usr/bin/node',
      impersonate: 'chrome',
      location: 'US',
      rateLimit: '2M',
      concurrentFragments: 4,
      remoteComponents: ['ejs:github'],
    });
    expect(args.slice(0, 3)).toEqual(['--ignore-config', '--config-locations', '/tmp/s.conf']);
    expect(args).toEqual(
      expect.arrayContaining([
        '--cookies',
        '/tmp/c.txt',
        '--proxy',
        'socks5://h:1',
        '--js-runtimes',
        'node:/usr/bin/node',
        '--impersonate',
        'chrome',
        '--xff',
        'US',
        '--limit-rate',
        '2M',
        '--remote-components',
        'ejs:github',
      ]),
    );
    expect(args).toContain('--cache-dir');
    expect(buildBaseArgs({ useYtdlpConfig: true })).not.toContain('--ignore-config');
    expect(buildBaseArgs({ cacheDir: false })).toContain('--no-cache-dir');
  });

  it('quotes config values safely', () => {
    expect(configQuote("pa'ss #x")).toBe(`'pa'"'"'ss #x'`);
  });

  it('builds search expressions', () => {
    expect(searchExpression('lofi', 'youtube', 5)).toBe('ytsearch5:lofi');
    expect(searchExpression('x', 'soundcloud')).toBe('scsearch10:x');
    expect(searchExpression('x', 'ytsearchdate', 500)).toBe('ytsearchdate100:x');
    expect(() => searchExpression('x', 'nope')).toThrow(/Unknown search site/);
  });
});

describe('download helpers', () => {
  it('parses progress lines', () => {
    expect(
      parseProgressLine(
        'TP{"status":"downloading","downloaded_bytes":50,"total_bytes_estimate":100.4,"speed":10,"eta":5}',
      ),
    ).toEqual({
      bytes: 50,
      total: 100,
      speedBps: 10,
      etaSec: 5,
      status: 'downloading',
    });
    expect(parseProgressLine('[download] 5%')).toBeUndefined();
    expect(parseProgressLine('TP{broken')).toBeUndefined();
  });

  it('reduces info to one format and escapes templates', () => {
    const raw = { id: 'x', requested_formats: [1], formats: [{ format_id: 'a+b' }, { format_id: 'c' }] };
    const single = singleFormatInfo(raw, 'a+b');
    expect(single.formats).toEqual([{ format_id: 'a+b' }]);
    expect(single).not.toHaveProperty('requested_formats');
    expect(() => singleFormatInfo(raw, 'zzz')).toThrow(/not in the extracted info/);
    expect(templateEscape('/tmp/100%/x')).toBe('/tmp/100%%/x');
  });
});

describe('cookies and platform', () => {
  it('turns a Cookie header into a Netscape file', () => {
    const text = headerToNetscape('SID=abc; SAPISID=def', '.youtube.com', 1000);
    const rows = text
      .trim()
      .split('\n')
      .filter((l) => l && !l.startsWith('#'));
    expect(text.startsWith('# Netscape HTTP Cookie File')).toBe(true);
    expect(rows).toEqual([
      `.youtube.com\tTRUE\t/\tTRUE\t${1000 + 365 * 86400}\tSID\tabc`,
      `.youtube.com\tTRUE\t/\tTRUE\t${1000 + 365 * 86400}\tSAPISID\tdef`,
    ]);
    expect(ensureNetscapeHeader('a\tb')).toMatch(/^# Netscape HTTP Cookie File\na\tb/);
    expect(ensureNetscapeHeader('# HTTP Cookie File\nx')).toBe('# HTTP Cookie File\nx');
  });

  it('picks the release asset per platform', () => {
    expect(releaseAsset({ platform: 'linux', arch: 'x64', musl: false })?.asset).toBe('yt-dlp_linux');
    expect(releaseAsset({ platform: 'linux', arch: 'x64', musl: true })?.asset).toBe('yt-dlp_musllinux');
    expect(releaseAsset({ platform: 'linux', arch: 'arm64', musl: false })?.asset).toBe(
      'yt-dlp_linux_aarch64',
    );
    expect(releaseAsset({ platform: 'darwin', arch: 'arm64' })?.asset).toBe('yt-dlp_macos');
    expect(releaseAsset({ platform: 'win32', arch: 'x64' })).toEqual({
      asset: 'yt-dlp.exe',
      binary: 'yt-dlp.exe',
    });
    expect(releaseAsset({ platform: 'freebsd', arch: 'x64' })).toBeUndefined();
    expect(versionDate('2026.11.23')).toBe(Date.UTC(2026, 10, 23));
    expect(versionDate('nightly')).toBeUndefined();
  });
});
