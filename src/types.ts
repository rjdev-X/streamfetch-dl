import type { Extractor } from './extractor/Extractor.js';

export type MediaType = 'video' | 'audio';

/**
 * `best` / `worst`, a resolution label such as `1080p`, `720p60`, `2160p120`, or an alias
 * (`8k`, `4k`, `2k`, `uhd`, `fhd`, `hd`). Missing qualities fall back unless `strict`.
 */
export type QualitySelector = 'best' | 'worst' | `${number}p` | `${number}p${number}` | (string & {});

export type Container = 'mp4' | 'webm' | 'mkv';

/** Output format for audio downloads. `original` keeps the source file untouched (no ffmpeg). */
export type AudioFormat = 'm4a' | 'aac' | 'opus' | 'ogg' | 'mp3' | 'flac' | 'wav' | 'original';

export type VideoCodec = 'avc1' | 'hevc' | 'vp8' | 'vp9' | 'av01' | 'other';

export type AudioCodec = 'mp4a' | 'opus' | 'vorbis' | 'mp3' | 'flac' | 'ac-3' | 'ec-3' | 'other';

/** yt-dlp's `dynamic_range`, normalised. `SDR` is the only non-HDR value. */
export type DynamicRange = 'SDR' | 'HDR' | 'HDR10' | 'HDR10+' | 'HLG' | 'DV';

export interface Thumbnail {
  url: string;
  width: number;
  height: number;
}

export interface Chapter {
  title: string;
  startSec: number;
  endSec?: number;
}

export interface AudioTrack {
  /** Language code (`en`, `de`, `pt-BR`, ...). */
  id: string;
  name: string;
  isDefault: boolean;
}

export interface SubtitleTrack {
  /** Language code as the site reports it (`en`, `en-US`, `de`, ...). */
  lang: string;
  name?: string;
  /** Available subtitle formats (`vtt`, `srt`, `ttml`, `json3`, ...). */
  formats: string[];
  /** True for machine-generated captions. */
  auto: boolean;
}

export interface MediaFormat {
  /** yt-dlp `format_id`, unique within one video (`137`, `251-drc`, `hls-1080p`, `http-720p`, ...). */
  id: string;
  /** Numeric YouTube itag when `id` is a plain number. Kept to ease migration from v1. */
  itag?: number;
  /** Direct (or manifest) URL as reported by yt-dlp. */
  url?: string;
  /** yt-dlp download protocol: `https`, `http`, `m3u8_native`, `http_dash_segments`, `ism`, ... */
  protocol: string;
  kind: 'video' | 'audio' | 'muxed' | 'image';
  /** Source container / extension as reported by yt-dlp (`mp4`, `webm`, `m4a`, `mp3`, `flv`, `ts`, ...). */
  container: string;
  mimeType?: string;
  /** Full codec string, e.g. `avc1.640028`, `vp09.00.51.08`, `av01.0.13M.08`, `hev1.1.6.L150`. */
  vcodec?: string;
  acodec?: string;
  width?: number;
  height?: number;
  fps?: number;
  hdr?: boolean;
  dynamicRange?: DynamicRange;
  /** Resolution label, e.g. `1080p60 HDR`. Portrait videos use the shorter side. */
  qualityLabel?: string;
  /** Bits per second (yt-dlp `tbr` × 1000), 0 when the site reports nothing. */
  bitrate: number;
  avgBitrate?: number;
  /** Exact size, or yt-dlp's approximation when only that is known. */
  contentLength?: number;
  audioSampleRate?: number;
  audioChannels?: number;
  audioTrack?: AudioTrack;
  /** Dynamic-range-compressed audio variant (YouTube). */
  isDrc?: boolean;
  /** yt-dlp `format_note`. */
  note?: string;
  /** Headers the site expects on media requests. */
  httpHeaders?: Record<string, string>;
}

export interface QualityOption {
  /** e.g. `2160p60 HDR`, `1080p`, `720p60`. Usable as a `quality` selector (minus the HDR suffix). */
  label: string;
  /** The "p" value (shorter side for portrait videos, as sites label it). */
  height: number;
  width?: number;
  fps: number;
  hdr: boolean;
  dynamicRange: DynamicRange;
  /** Codec families available at this quality, best first. */
  codecs: VideoCodec[];
  formatIds: string[];
  /** Estimated size of the largest video stream plus the best audio, in bytes. */
  estSizeBytes?: number;
}

export interface AudioQualityOption {
  /** e.g. `160kbps opus`. */
  label: string;
  id: string;
  codec: AudioCodec;
  container: string;
  bitrateKbps: number;
  sampleRate?: number;
  channels?: number;
  language?: string;
  isDefault: boolean;
  isDrc: boolean;
  estSizeBytes?: number;
}

export interface VideoInfo {
  /** The site's id for the video (an 11-character id on YouTube). */
  id: string;
  /** Canonical page URL (`webpage_url`). */
  url: string;
  title: string;
  author: string;
  channelId?: string;
  channelUrl?: string;
  description: string;
  durationSec: number;
  viewCount?: number;
  likeCount?: number;
  uploadDate?: string;
  keywords: string[];
  categories?: string[];
  thumbnails: Thumbnail[];
  isLive: boolean;
  /**
   * `true` when the page has no video and no audio, only pictures (a Pinterest pin, a photo post). The pictures are in
   * `thumbnails` (best first); `images()` / `downloadImages()` / `downloadAny()` save them.
   */
  pictureOnly?: boolean;
  /**
   * yt-dlp's warnings from extracting this link (only present when there were some). When a video has no formats they
   * say why: no JavaScript runtime, an unsolved YouTube challenge, a login that only gets SABR streams, ...
   */
  warnings?: string[];
  isUpcoming: boolean;
  /** Minimum viewer age (yt-dlp `age_limit`), 0 when unrestricted. */
  ageLimit?: number;
  /** yt-dlp `availability`: `public`, `unlisted`, `private`, `needs_auth`, `subscriber_only`, `premium_only`. */
  availability?: string;
  chapters: Chapter[];
  subtitles: SubtitleTrack[];
  /** Normalised raw list. DRM and non-media formats (storyboards) are already removed. */
  formats: MediaFormat[];
  /** Grouped, de-duplicated, best first. */
  qualities: QualityOption[];
  /** Best first. */
  audioQualities: AudioQualityOption[];
  /** yt-dlp extractor that produced this info (`youtube`, `vimeo`, `twitter`, ...). */
  extractor: string;
}

export interface PlaylistEntry {
  id: string;
  /** Page URL to hand back to streamfetch-dl/yt-dlp. */
  url: string;
  title: string;
  author?: string;
  durationSec?: number;
}

export interface PlaylistInfo {
  id: string;
  url?: string;
  title: string;
  author?: string;
  extractor?: string;
  entries: PlaylistEntry[];
  /** `true` when some items of this post are pictures without video or audio (a photo carousel). */
  hasPictures?: boolean;
}

export type ResolvedTarget =
  { kind: 'video'; info: VideoInfo } | { kind: 'playlist'; playlist: PlaylistInfo };

export interface TimeRange {
  /** Seconds, or `HH:MM:SS(.ms)` / `MM:SS`. */
  start?: string | number;
  end?: string | number;
}

export interface SubtitleOptions {
  /** Language codes or yt-dlp patterns (`en`, `en.*`, `de`, `all`). */
  languages: string[];
  /** Include machine-generated captions. Default `false`. */
  auto?: boolean;
  /** `embed` into the video file, save as `file`s next to it, or `both`. Default `file`. */
  mode?: 'embed' | 'file' | 'both';
}

export interface DownloadOptions {
  /** Default `'video'`. `'image'` saves a picture or GIF the site serves as a media file. */
  type?: MediaType | 'image';
  /** Default `'best'`. */
  quality?: QualitySelector;
  /** Throw instead of falling back to the nearest lower quality. */
  strict?: boolean;
  /** Prefer HDR streams (HDR10, HLG, Dolby Vision) when available. Default `false` (SDR preferred). */
  hdr?: boolean;
  /** Default mp4; incompatible codecs switch to mkv unless transcoding is allowed. */
  container?: Container;
  /** Video codec preference, best first. Overrides the per-container default. */
  codecPreference?: VideoCodec[];
  /** Re-encode instead of switching container when codecs are incompatible. Slow. */
  allowTranscode?: boolean;
  /** For `type: 'audio'`. Default `'m4a'`. */
  audioFormat?: AudioFormat;
  /** Bitrate used when transcoding audio (`mp3`, `m4a` from opus, ...). Default `'192k'`. */
  audioBitrate?: string;
  /** Audio language track id or name (e.g. `'en'`, `'de'`). Default: the original track. */
  audioLanguage?: string;

  /** Exact video format (`id` from `info.formats`). */
  videoFormatId?: string;
  /** Exact audio format (`id` from `info.formats`). */
  audioFormatId?: string;
  /** @deprecated v1 name for `videoFormatId`. */
  videoItag?: number;
  /** @deprecated v1 name for `audioFormatId`. */
  audioItag?: number;

  range?: TimeRange;
  /** Subtitles to save and/or embed. */
  subtitles?: SubtitleOptions;
  /** Default: current working directory. */
  outputDir?: string;
  /** Filename template without extension. Default: {title} [{id}]. Available tokens are listed in docs/API.md. */
  filename?: string;
  /** Replace an existing output file. Default `false` (throws `FileExistsError`). */
  overwrite?: boolean;
  /** Return early (result `skipped: true`) instead of throwing when the output already exists. */
  skipExisting?: boolean;
  /** Write title/artist/date/description/chapters into the file. Default `true`. */
  embedMetadata?: boolean;
  /** Embed the thumbnail as cover art where the container supports it. Default `true`. */
  embedThumbnail?: boolean;
  /**
   * Let yt-dlp perform the whole download (format selection, merge, post-processing) instead of streamfetch-dl's
   * pipeline. Unlocks everything yt-dlp can do through `ytdlpArgs` (SponsorBlock, split chapters, ...).
   */
  native?: boolean;
  /** Raw yt-dlp `-f` expression (`bv*[height<=1080]+ba/b`). Implies `native`. */
  formatSelector?: string;
  /** Download a live stream (native mode). Without this, live streams are refused. */
  live?: boolean | { fromStart?: boolean };
  /** Extra yt-dlp arguments appended to every yt-dlp run of this download. Powerful; unchecked. */
  ytdlpArgs?: string[];
  /** Per-download override of {@link StreamFetchOptions.engine}. */
  engine?: DownloadEngine;
  /** Bytes per HTTP range request (direct engine) / yt-dlp `--http-chunk-size`. Default 10 MiB. */
  chunkSize?: number;
  /** Retries per chunk or fragment without progress. Default 5. */
  retries?: number;
  signal?: AbortSignal;
  /** Per-download progress callback (in addition to the `progress` event). */
  onProgress?: (event: ProgressEvent) => void;
}

export type DownloadEngine = 'auto' | 'ytdlp' | 'direct';

export interface StreamOptions {
  type?: MediaType;
  quality?: QualitySelector;
  /** Exact format id (see `info.formats`). */
  formatId?: string;
  /** @deprecated v1 name for `formatId`. */
  itag?: number;
  audioLanguage?: string;
  chunkSize?: number;
  retries?: number;
  engine?: DownloadEngine;
  signal?: AbortSignal;
}

export interface DownloadResult {
  path: string;
  /** True when `skipExisting` found the output already present; nothing was downloaded. */
  skipped?: boolean;
  sizeBytes: number;
  container: string;
  video?: MediaFormat;
  audio?: MediaFormat;
  /** Set when a picture or GIF was saved (`type: 'image'`, or a source that only has images). */
  image?: MediaFormat;
  /** Subtitle files written next to the output (mode `file`/`both`). */
  subtitleFiles?: string[];
  info: VideoInfo;
  durationMs: number;
  warnings: string[];
}

export interface FormatDownloadOptions {
  /** `'all'` (default) or a list of format ids from `info.formats`. */
  formats?: 'all' | string[];
  /** Only these kinds when `formats` is `'all'`. Default: every kind. */
  kinds?: MediaFormat['kind'][];
  outputDir?: string;
  /** Default `{title} [{id}] [{formatId}]`. Tokens as for `download`, plus `{kind}`. */
  filename?: string;
  overwrite?: boolean;
  skipExisting?: boolean;
  /** Parallel downloads. Default 2. */
  concurrency?: number;
  engine?: DownloadEngine;
  signal?: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
}

export interface FormatDownloadResult {
  format: MediaFormat;
  ok: boolean;
  path?: string;
  sizeBytes?: number;
  skipped?: boolean;
  error?: Error;
}

export interface ThumbnailDownloadOptions {
  /** Save every thumbnail size/format the site lists instead of only the best one. */
  all?: boolean;
  outputDir?: string;
  /** Default `{title} [{id}] thumbnail`. */
  filename?: string;
  overwrite?: boolean;
  signal?: AbortSignal;
}

export interface ThumbnailDownloadResult {
  path: string;
  url: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface BatchItemResult {
  input: string;
  ok: boolean;
  result?: DownloadResult;
  error?: Error;
}

export type Stage = 'info' | 'video' | 'audio' | 'subtitles' | 'thumbnail' | 'merge' | 'convert' | 'done';

export interface ProgressEvent {
  videoId: string;
  stage: Stage;
  /** Bytes transferred. For ffmpeg stages (`merge`/`convert`) this is percent done, with `total` 100. */
  bytes: number;
  total?: number;
  /** 0–100. For ffmpeg stages this is media time processed / duration. */
  percent: number;
  speedBps?: number;
  etaSec?: number;
}

export interface WarningEvent {
  videoId?: string;
  code: string;
  message: string;
}

export interface RetryEvent {
  videoId?: string;
  stage: Stage;
  attempt: number;
  reason: string;
  delayMs: number;
}

export type StreamFetchEvents = {
  progress: [ProgressEvent];
  warning: [WarningEvent];
  retry: [RetryEvent];
};

export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

/** yt-dlp `--extractor-args`: `{ youtube: { player_client: ['tv', 'web'] } }`. */
export type ExtractorArgs = Record<string, Record<string, string | number | boolean | readonly string[]>>;

export interface StreamFetchOptions {
  /**
   * Overrides the cookie server and the bundled sessions with a cookies.txt path or a raw `Cookie` header
   * (YouTube), or a list of them: streamfetch-dl then rotates to the next one when a session is refused (bot check,
   * login or age wall). `false` disables every built-in session. Cookies for any site work through a Netscape
   * cookies.txt.
   */
  cookies?: string | string[] | false;
  /**
   * Cookie server to fetch YouTube sessions from (`GET <url>/api/sessions`). Sessions are cached for five
   * minutes, refused ones are reported to the server, and the bundled sessions are used if it is unreachable.
   * Default: the built-in server, or `STREAMFETCH_COOKIES_URL`. `false` turns the server off. Ignored when
   * `cookies` or `cookiesFromBrowser` is set.
   */
  cookiesUrl?: string | false;
  /** API key sent to the cookie server as `x-api-key`, when the server requires one. */
  cookiesApiKey?: string;
  /** Read cookies from an installed browser (yt-dlp syntax: `chrome`, `firefox:profile`, `edge+keyring`). */
  cookiesFromBrowser?: string;
  /** HTTP(S)/SOCKS proxy URL, e.g. `http://user:pass@127.0.0.1:8080` or `socks5://127.0.0.1:1080`. */
  proxy?: string;
  /**
   * Explicit ffmpeg binary. Default: `STREAMFETCH_FFMPEG_PATH`, then ffmpeg-static, then `PATH`, then a copy that
   * streamfetch-dl downloads once into its cache folder.
   */
  ffmpegPath?: string;
  /** Download ffmpeg into the cache folder when none is found (verified by checksum). Default `true`. */
  ffmpegAutoInstall?: boolean;
  /** Explicit yt-dlp binary. Default: `STREAMFETCH_YTDLP_PATH`, managed copy, then `PATH`. */
  ytdlpPath?: string;
  /** Download yt-dlp from its GitHub releases when none is found. Default `true`. */
  ytdlpAutoInstall?: boolean;
  /** yt-dlp release channel. `nightly` gets site fixes first. Default `stable` (or `STREAMFETCH_YTDLP_CHANNEL`). */
  ytdlpChannel?: 'stable' | 'nightly' | 'master';
  /**
   * Keep the managed yt-dlp fresh: a new release is installed automatically after a self-test, and the previous
   * version is kept for rollback. Default `'daily'`; `false` turns it off. Never touches a binary you point at yourself.
   */
  ytdlpAutoUpdate?: boolean | 'daily' | 'weekly';
  /** Explicit gallery-dl binary (images and galleries). Default: `STREAMFETCH_GALLERYDL_PATH`, managed copy, then `PATH`. */
  gallerydlPath?: string;
  /** Download gallery-dl from codeberg.org when it is first needed. Default `true`. */
  gallerydlAutoInstall?: boolean;
  /** Keep the managed gallery-dl fresh (same rules as `ytdlpAutoUpdate`; follows it by default). */
  gallerydlAutoUpdate?: boolean | 'daily' | 'weekly';
  /** Which download path to use. `auto` = yt-dlp, except for custom extractors. */
  engine?: DownloadEngine;
  /** YouTube PO token (`web.gvs+TOKEN`, or just the token for the web client). */
  poToken?: string;
  /** Visitor data the PO token was minted for. */
  visitorData?: string;
  /** YouTube player clients to try, in order (e.g. `tv`, `web_safari`, `mweb`, `ios`). */
  clients?: string[];
  /** Any yt-dlp extractor argument, for any site. */
  extractorArgs?: ExtractorArgs;
  /** Account login for sites that support it. Passed through a private temp config, never argv. */
  username?: string;
  password?: string;
  twoFactor?: string;
  /** Password for password-protected videos (Vimeo, ...). */
  videoPassword?: string;
  /** Use `~/.netrc` credentials. */
  netrc?: boolean;
  /** Browser impersonation for sites behind TLS fingerprinting (`chrome`, `safari`, `''` for any). */
  impersonate?: string;
  /** JavaScript runtime for YouTube challenges, `name[:path]`. Default: the runtime streamfetch-dl runs on. */
  jsRuntime?: string;
  /** yt-dlp remote components to allow (`ejs:github`, `ejs:npm`). Default none. */
  remoteComponents?: string[];
  /** Read the user's yt-dlp config files too. Default `false` (reproducible runs). */
  useYtdlpConfig?: boolean;
  /** Extra yt-dlp arguments added to every run. */
  ytdlpArgs?: string[];
  /** Parallel fragments for HLS/DASH downloads (yt-dlp `-N`). Default 4. */
  concurrentFragments?: number;
  /** Maximum download rate per yt-dlp process, e.g. `2M`. */
  rateLimit?: string;
  /** Process pacing: 2 concurrent extractions, 300 ms apart by default. A rate limit pauses the instance. */
  requestPacing?: { maxConcurrent?: number; minIntervalMs?: number };
  /** Interface language, e.g. `'en'` (YouTube). */
  lang?: string;
  /** Fake the viewer's country, e.g. `'US'` (geo-restriction bypass via X-Forwarded-For). */
  location?: string;
  /** Directory for yt-dlp's and streamfetch-dl's caches. `false` disables persistence. */
  cacheDir?: string | false;
  /**
   * Directory for temporary download files, secrets and the folders the standalone yt-dlp / gallery-dl unpack
   * themselves into (about 90 MB per running copy). Default: the OS temp dir, or a folder next to the engine cache
   * when the temp dir has too little room (many panels give `/tmp` only 100 MB). The `STREAMFETCH_TMPDIR`
   * environment variable does the same. Shared by all instances in the process.
   */
  tempDir?: string;
  /** Custom fetch for thumbnails and the direct engine (takes precedence over `proxy`). */
  fetch?: typeof fetch;
  logger?: Logger;
  /** Replace the yt-dlp engine entirely; selection and downloads still use normalized formats. */
  extractor?: Extractor;
}
