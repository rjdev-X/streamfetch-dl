import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  fetchMediaChunks,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_RETRIES,
  type MediaSource,
} from './download/chunked.js';
import { SpeedMeter, createThrottle } from './download/progress.js';
import { runQueue } from './download/queue.js';
import { configureScratch, scratchRoot } from './ytdlp/scratch.js';
import { downloadToFile } from './download/resume.js';
import {
  AgeRestrictedError,
  AuthRequiredError,
  BotCheckError,
  DrmProtectedError,
  FfmpegNotFoundError,
  FileExistsError,
  GalleryDlNotFoundError,
  InvalidArgumentError,
  LiveStreamError,
  NetworkError,
  NoSuitableFormatError,
  PoTokenError,
  PrivateVideoError,
  MembersOnlyError,
  RegionBlockedError,
  UnsupportedUrlError,
  VideoUnavailableError,
  YtDlpError,
  type StreamFetchError,
  isAbortLike,
  throwIfAborted,
} from './errors.js';
import type { ExtractedVideo, Extractor, ResolveOptions } from './extractor/Extractor.js';
import {
  AUDIO_ENCODER,
  COVER_AUDIO_FORMATS,
  buildAudioArgs,
  buildChaptersMetadata,
  buildCoverArgs,
  buildMergeArgs,
  type ConvertFormat,
  type MetadataTags,
} from './ffmpeg/commands.js';
import { resolveFfmpeg, type ResolvedFfmpeg } from './ffmpeg/resolve.js';
import { buildLinks, type LinksOptions, type LinksResult } from './links.js';
import { buildTree, unloadedGroups, countNodes, type ExtractTree, type MediaGroup } from './extract/tree.js';
import {
  downloadGallery,
  listGallery,
  type GalleryDownloadResult,
  type ImageList,
} from './gallery/client.js';
import {
  resolveGalleryDl,
  rollbackGalleryDl,
  updateGalleryDl,
  type ResolvedGalleryDl,
} from './gallery/resolve.js';
import {
  convertImage,
  extractFrame,
  videoToGif,
  type ConvertImageOptions,
  type FrameOptions,
  type GifOptions,
  type ImageToolResult,
} from './image/tools.js';
import { probeFfmpeg, runFfmpeg } from './ffmpeg/run.js';
import { silentLogger } from './logger.js';
import { assertClientOptions, assertDownloadOptions } from './utils/validate.js';
import { blamesSolver, classifyFailure, explainNoFormats } from './ytdlp/failures.js';
import type { SelectOptions } from './selector/select.js';
import { formatVideoCodec } from './selector/compat.js';
import {
  buildAudioQualities,
  buildQualities,
  isDirectDownloadable,
  isDownloadable,
} from './selector/qualities.js';
import {
  selectFormats,
  type AudioPlan,
  type ImagePlan,
  type SelectionPlan,
  type VideoPlan,
} from './selector/select.js';
import type {
  BatchItemResult,
  DownloadEngine,
  DownloadOptions,
  DownloadResult,
  FormatDownloadOptions,
  FormatDownloadResult,
  Logger,
  MediaFormat,
  PlaylistInfo,
  ProgressEvent,
  ResolvedTarget,
  Stage,
  StreamOptions,
  ThumbnailDownloadOptions,
  ThumbnailDownloadResult,
  StreamFetchEvents,
  StreamFetchOptions,
  VideoInfo,
} from './types.js';
import { bundledSessions } from './utils/bundled-cookies.js';
import {
  type CookieServerOptions,
  type SiteSession,
  dropServerSession,
  getServerSessions,
  getSiteDirectory,
  getSiteSessions,
  isYouTubeInput,
  reportRefusedSession,
  resolveCookiesUrl,
  siteForUrl,
} from './utils/cookie-server.js';
import { headerToNetscape, loadCookiesAsNetscape, withSapisid } from './utils/cookies.js';
import { renderTemplate, sanitizeFilename } from './utils/filename.js';
import {
  defaultCacheDir,
  ensureWritableDir,
  fileSize,
  moveFile,
  pathExists,
  removeQuietly,
} from './utils/fs.js';
import { RequestGovernor } from './utils/governor.js';
import { urlExpiresAt } from './utils/http.js';
import { createProxyFetch } from './utils/proxy.js';
import { resolveRange, type ResolvedRange } from './utils/time.js';
import { normalizeInput, parseTarget } from './utils/url.js';
import { defaultJsRuntime, type EngineConfig } from './ytdlp/args.js';
import {
  downloadSubtitles,
  isStaleDownloadError,
  runDownload,
  singleFormatInfo,
  streamFormat,
  templateEscape,
  writeInfoFile,
} from './ytdlp/download.js';
import { YtDlpExtractor, type EngineHandle } from './ytdlp/extractor.js';
import {
  resolveYtDlp,
  rollbackYtDlp,
  updateYtDlp,
  type ResolvedYtDlp,
  type YtDlpChannel,
} from './ytdlp/resolve.js';
import { SecretFiles, configQuote } from './ytdlp/secrets.js';

export const DEFAULT_FILENAME_TEMPLATE = '{title} [{id}]';
const PROGRESS_INTERVAL_MS = 100;
const THUMBNAIL_TIMEOUT_MS = 15_000;
/** Re-extract before downloading when stream URLs expire sooner than this. */
const URL_EXPIRY_MARGIN_MS = 5 * 60_000;
/** Cached extractions are reused this long at most (live/premiere state can change). */
const EXTRACTION_TTL_MS = 30 * 60_000;
const EXTRACTION_CACHE_SIZE = 64;
const MAX_STREAM_REFRESHES = 2;
/** Audio extensions ffmpeg can re-mux when trimming or embedding a cover. */
const REMUXABLE_AUDIO = new Set(['m4a', 'aac', 'opus', 'ogg', 'mp3', 'flac', 'wav']);

interface CachedExtraction {
  video: ExtractedVideo;
  at: number;
}

function isFresh(entry: CachedExtraction, now = Date.now()): boolean {
  if (now - entry.at > EXTRACTION_TTL_MS) return false;
  const expiries = entry.video.info.formats
    .map((f) => urlExpiresAt(f.url))
    .filter((t): t is number => t !== undefined);
  return expiries.every((t) => t - now > URL_EXPIRY_MARGIN_MS);
}

export type StreamFetchStream = Readable & { format: MediaFormat; info: VideoInfo };

export interface ExtractOptions {
  signal?: AbortSignal;
  /** Only these items of a playlist, yt-dlp syntax: `1:10,15`. */
  items?: string;
  /** How many levels of linked groups to open (channel → playlists → videos). Default 0, maximum 3. */
  depth?: number;
  /** Safety limit for extra requests while opening groups. Default 25. */
  maxRequests?: number;
}

type GalleryCommon = {
  /** gallery-dl range such as `1-10`, `5`, `3-` or `1,4,9-12`. */
  range?: string;
  /** Only the first N files. */
  limit?: number;
  /** Seconds to wait between requests. */
  sleep?: number;
  /** Netscape cookies.txt for sites that need a login (Instagram, for example). */
  cookiesFile?: string;
  /** Take the login from an installed browser instead: `firefox`, `chrome:Profile 1`, … */
  cookiesFromBrowser?: string;
  signal?: AbortSignal;
};

export type ImagesOptions = GalleryCommon;

export interface DownloadImagesOptions extends GalleryCommon {
  /** Folder to save into. Default: the current folder. */
  outputDir?: string;
  /** gallery-dl filename format, e.g. `{id}_{num}.{extension}`. */
  filename?: string;
  overwrite?: boolean;
  /** Called after each file. */
  onFile?: (file: string, index: number) => void;
}

export interface DownloadAnyOptions extends DownloadOptions {
  /** Settings used when the link turns out to be a picture gallery. */
  images?: DownloadImagesOptions;
}

/** What `downloadImages()` saved. */
export interface ImagesDownloadResult extends GalleryDownloadResult {
  /** `files.length + skipped.length`. */
  count: number;
  /**
   * `'gallery-dl'` (every picture of the post, full quality), or `'thumbnail'` when gallery-dl cannot be used for this
   * link (unknown to it, or not available on this machine) and the one picture yt-dlp found was saved instead.
   */
  source?: 'gallery-dl' | 'thumbnail';
}

export type AnyDownloadResult =
  { kind: 'media'; result: DownloadResult } | { kind: 'images'; result: ImagesDownloadResult };

interface Track {
  format: MediaFormat;
  stage: Stage;
  file: string;
}

interface SessionSource {
  kind: 'header' | 'input';
  value: string;
  /** Set for sessions that came from the cookie server (used to report refusals). */
  serverId?: string;
}

/** The cookie server's logins for one site (Instagram, X, ...) and which of them is in use right now. */
interface SiteLogins {
  site: string;
  sessions: SiteSession[];
  /** Identifies `sessions`, so a refreshed list is only swapped in when it changed. */
  signature: string;
  index: number;
  /** Bumped on every rotation so concurrent failures only rotate once. */
  generation: number;
}

/** The site turned the current login away (bot check, login wall, age wall): another login may get through. */
function isSessionRefusal(error: unknown): boolean {
  return (
    error instanceof BotCheckError ||
    error instanceof AuthRequiredError ||
    error instanceof AgeRestrictedError
  );
}

/** The video has something to download: at least one audio or video format (pictures alone do not count). */
function hasMediaFormats(video: ExtractedVideo): boolean {
  return video.info.formats.some((f) => f.kind !== 'image' && isDownloadable(f));
}

/** Videos that legitimately have no formats yet (a live stream, a premiere): not worth retrying with another login. */
function mayHaveNoFormats(video: ExtractedVideo): boolean {
  return (
    video.info.isLive ||
    video.info.isUpcoming ||
    (video.warnings ?? []).some((w) =>
      /premiere|will begin|live event|scheduled|upcoming|is offline/i.test(w),
    )
  );
}

/** `selectFormats`, but when there is nothing to select the error says why (from yt-dlp's warnings). */
/** The errors yt-dlp reports as plain warnings once `--ignore-no-formats-error` is on: the video exists but cannot be had. */
const REFUSALS = [
  BotCheckError,
  AgeRestrictedError,
  PrivateVideoError,
  MembersOnlyError,
  RegionBlockedError,
  DrmProtectedError,
  PoTokenError,
  AuthRequiredError,
  VideoUnavailableError,
];

/** Turn a warning such as "Sign in to confirm you're not a bot" or "This video is private" into its typed error. */
function errorFromWarnings(warnings: readonly string[], url: string): StreamFetchError | undefined {
  for (const warning of warnings) {
    const error = classifyFailure(`ERROR: ${warning}`, 'extract', url);
    if (REFUSALS.some((refusal) => error instanceof refusal)) {
      if (error.details) error.details.warnings = warnings;
      return error;
    }
  }
  return undefined;
}

function selectFor(info: VideoInfo, formats: MediaFormat[], options: SelectOptions) {
  try {
    return selectFormats(formats, options);
  } catch (error) {
    if (!(error instanceof NoSuitableFormatError) || error.details?.reason !== 'no-formats') throw error;
    const warnings = info.warnings ?? [];
    const named = errorFromWarnings(warnings, info.url);
    if (named) throw named;
    const why = explainNoFormats(warnings);
    const said = warnings.slice(0, 2).join(' | ');
    throw new NoSuitableFormatError(
      `No downloadable formats were returned for this video${why ? `: ${why.reason}` : ''}.${
        said ? ` yt-dlp said: ${said}` : ''
      }`,
      {
        ...(why ? { hint: why.hint } : {}),
        details: { reason: 'no-formats', warnings },
        cause: error,
      },
    );
  }
}

/** An ImageList for a picture-only page, built from the best picture yt-dlp found. */
function pictureList(info: VideoInfo): ImageList {
  const best = info.thumbnails[0];
  if (!best) return { items: [], queued: [], category: info.extractor };
  let extension = 'jpg';
  try {
    const ext = /\.([a-z0-9]{3,4})$/i.exec(new URL(best.url).pathname)?.[1]?.toLowerCase();
    if (ext) extension = ext === 'jpeg' ? 'jpg' : ext;
  } catch {
    // keep jpg
  }
  return {
    items: [
      {
        url: best.url,
        index: 1,
        filename: `${info.extractor} ${info.id}`,
        extension,
        ...(best.width ? { width: best.width } : {}),
        ...(best.height ? { height: best.height } : {}),
        category: info.extractor,
        subcategory: 'picture',
        id: info.id,
        raw: { source: 'yt-dlp' },
      },
    ],
    queued: [],
    category: info.extractor,
    subcategory: 'picture',
  };
}

export class StreamFetch extends EventEmitter<StreamFetchEvents> {
  readonly #options: StreamFetchOptions;
  readonly #logger: Logger;
  readonly #secrets: SecretFiles;
  readonly #governor: RequestGovernor;
  readonly #raw = new WeakMap<VideoInfo, ExtractedVideo>();
  readonly #activeTempDirs = new Set<string>();
  readonly #extractions = new Map<string, CachedExtraction>();
  #ready: Promise<{ extractor: Extractor; fetch: typeof fetch }> | undefined;
  #ffmpeg: Promise<ResolvedFfmpeg> | undefined;
  #fetchReady: Promise<typeof fetch> | undefined;
  #binary: Promise<ResolvedYtDlp> | undefined;
  #config: Promise<EngineConfig> | undefined;
  #gallery: Promise<ResolvedGalleryDl> | undefined;
  readonly #channel: YtDlpChannel;
  /** Cookie sources in rotation order: your list, the cookie server's sessions, or the bundled ones. Empty = signed out. */
  #sessions: SessionSource[] | undefined;
  /** Identifies the server sessions in `#sessions`, so a refreshed list is only swapped in when it changed. */
  #serverSignature: string | undefined;
  #sessionIndex = 0;
  /** Bumped on every rotation so concurrent failures only rotate once. */
  #sessionGeneration = 0;
  /** Until when YouTube links go without a login first (the logins returned no formats, a plain request did). */
  #anonymousUntil = 0;
  /** Links currently being extracted without the built-in login. */
  readonly #anonymousLinks = new Set<string>();
  /** Logins the cookie server gave for other sites, by site id. */
  readonly #siteLogins = new Map<string, SiteLogins>();
  /** cookies.txt files written for those logins, by content hash. */
  readonly #siteFiles = new Map<string, Promise<string>>();

  constructor(options: StreamFetchOptions = {}) {
    super();
    assertClientOptions(options);
    this.#options = { ...options };
    this.#logger = options.logger ?? silentLogger;
    this.#secrets = new SecretFiles(options.tempDir);
    configureScratch({ tempDir: options.tempDir, cacheDir: options.cacheDir || undefined });
    this.#governor = new RequestGovernor(options.requestPacing);
    this.#channel =
      options.ytdlpChannel ?? (process.env.STREAMFETCH_YTDLP_CHANNEL as YtDlpChannel | undefined) ?? 'stable';
  }

  /** Validate authentication, proxy settings and the yt-dlp engine before the first request. */
  static async create(options: StreamFetchOptions = {}): Promise<StreamFetch> {
    const instance = new StreamFetch(options);
    await instance.#init();
    if (!options.extractor) await instance.#engineBinary();
    return instance;
  }

  /** Remove temporary secrets (cookie file, credentials). Safe to call more than once. */
  async close(): Promise<void> {
    await this.#secrets.close();
    this.#config = undefined;
    this.#siteFiles.clear();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  /** The fetch for our own requests (engine downloads, thumbnails): the caller's, or one that goes through `proxy`. */
  #baseFetch(): Promise<typeof fetch> {
    this.#fetchReady ??= (async () => {
      const { fetch: custom, proxy } = this.#options;
      if (custom) return custom;
      return proxy && !/^socks/i.test(proxy) ? createProxyFetch(proxy) : globalThis.fetch;
    })();
    this.#fetchReady.catch(() => {
      this.#fetchReady = undefined;
    });
    return this.#fetchReady;
  }

  #engineBinary(signal?: AbortSignal): Promise<ResolvedYtDlp> {
    this.#binary ??= this.#baseFetch().then((fetchFn) =>
      resolveYtDlp({
        path: this.#options.ytdlpPath,
        cacheDir: this.#options.cacheDir,
        autoInstall: this.#options.ytdlpAutoInstall,
        autoUpdate: this.#options.ytdlpAutoUpdate,
        channel: this.#channel,
        fetch: fetchFn,
        logger: this.#logger,
        signal,
      }),
    );
    this.#binary.catch(() => {
      this.#binary = undefined;
    });
    return this.#binary;
  }

  #engineConfig(): Promise<EngineConfig> {
    this.#config ??= this.#buildEngineConfig();
    this.#config.catch(() => {
      this.#config = undefined;
    });
    return this.#config;
  }

  /**
   * The engine settings for one link: the normal ones, with the cookie server's login for that link's site (Instagram,
   * X, ...) swapped in when it has one. YouTube links and links without a login keep the normal cookies.
   */
  async #configFor(url?: string): Promise<EngineConfig> {
    const base = await this.#engineConfig();
    if (url && this.#anonymousLinks.has(url)) {
      const { cookieFile: _login, ...plain } = base;
      return plain;
    }
    const logins = await this.#loginsFor(url);
    const current = logins?.sessions[logins.index % Math.max(logins.sessions.length, 1)];
    return current ? { ...base, cookieFile: await this.#siteCookieFile(current) } : base;
  }

  /** The cookies.txt of one server login, written once to the private temp folder. */
  #siteCookieFile(session: SiteSession): Promise<string> {
    const key = createHash('sha256').update(session.netscape).digest('hex').slice(0, 20);
    let file = this.#siteFiles.get(key);
    if (!file) {
      file = this.#secrets.write(`site-${key}.txt`, session.netscape);
      this.#siteFiles.set(key, file);
      file.catch(() => this.#siteFiles.delete(key));
    }
    return file;
  }

  /**
   * The logins the cookie server has for the site `url` is on, or `undefined` (YouTube link, no login for the site,
   * own cookies given, server off or too old). Only the site's name is sent to the server, never the link.
   */
  async #loginsFor(url: string | undefined): Promise<SiteLogins | undefined> {
    if (!url || isYouTubeInput(url)) return undefined;
    const server = this.#cookieServer();
    if (!server) return undefined;
    const warn = (error: Error) =>
      this.#logger.warn(`Cookie server unavailable (${error.message}); continuing without site cookies`);
    const site = siteForUrl(await getSiteDirectory(server, warn), url);
    if (!site) return undefined;
    const fetched = await getSiteSessions(server, site, warn);
    const known = this.#siteLogins.get(site);
    if (fetched === null) return known && known.sessions.length > 0 ? known : undefined;
    if (fetched.length === 0) {
      this.#siteLogins.delete(site);
      return undefined;
    }
    const signature = fetched.map((s) => s.id).join('\n');
    if (known && known.signature === signature) return known;
    const previous = known?.sessions[known.index % Math.max(known.sessions.length, 1)];
    const keptIndex = previous ? fetched.findIndex((s) => s.id === previous.id) : -1;
    const logins: SiteLogins = {
      site,
      sessions: fetched,
      signature,
      // Start somewhere different per instance so a fleet of bots spreads over the accounts.
      index: keptIndex >= 0 ? keptIndex : fetched.length > 1 ? Math.floor(Math.random() * fetched.length) : 0,
      generation: known?.generation ?? 0,
    };
    this.#siteLogins.set(site, logins);
    return logins;
  }

  async #buildEngineConfig(): Promise<EngineConfig> {
    const o = this.#options;
    const config: EngineConfig = {
      proxy: o.proxy,
      cacheDir: o.cacheDir === false ? false : (o.cacheDir ?? defaultCacheDir()),
      poToken: o.poToken,
      visitorData: o.visitorData,
      clients: o.clients,
      extractorArgs: o.extractorArgs,
      lang: o.lang,
      location: o.location,
      impersonate: o.impersonate,
      jsRuntime: o.jsRuntime ?? defaultJsRuntime(),
      remoteComponents: o.remoteComponents,
      useYtdlpConfig: o.useYtdlpConfig,
      concurrentFragments: o.concurrentFragments ?? 4,
      rateLimit: o.rateLimit,
      sleepRequestsSec: undefined,
      netrc: o.netrc,
      extraArgs: o.ytdlpArgs,
    };
    if (typeof config.cacheDir === 'string')
      await mkdir(config.cacheDir, { recursive: true }).catch(() => undefined);

    if (o.cookiesFromBrowser) config.cookiesFromBrowser = o.cookiesFromBrowser;
    const pool = await this.#sessionPool();
    const current = pool[this.#sessionIndex % Math.max(pool.length, 1)];
    if (current) {
      const text =
        current.kind === 'header'
          ? headerToNetscape(withSapisid(current.value))
          : await loadCookiesAsNetscape(current.value);
      config.cookieFile = await this.#secrets.write('cookies.txt', text);
    }

    const credentials: string[] = [];
    if (o.username) credentials.push(`--username ${configQuote(o.username)}`);
    if (o.password) credentials.push(`--password ${configQuote(o.password)}`);
    if (o.twoFactor) credentials.push(`--twofactor ${configQuote(o.twoFactor)}`);
    if (o.videoPassword) credentials.push(`--video-password ${configQuote(o.videoPassword)}`);
    if (credentials.length)
      config.secretConfig = await this.#secrets.write('credentials.conf', `${credentials.join('\n')}\n`);

    try {
      config.ffmpegLocation = (await this.resolveFfmpeg()).path;
    } catch {
      // yt-dlp can still run without ffmpeg for plain downloads; ffmpeg steps report their own error.
    }
    return config;
  }

  #cookieServer(): CookieServerOptions | undefined {
    const o = this.#options;
    if (o.cookies !== undefined || o.cookiesFromBrowser) return undefined;
    const url = resolveCookiesUrl(o.cookiesUrl);
    if (!url) return undefined;
    return { url, apiKey: o.cookiesApiKey, fetch: o.fetch };
  }

  async #sessionPool(): Promise<SessionSource[]> {
    const o = this.#options;
    if (o.cookies === undefined && !o.cookiesFromBrowser) return this.#defaultSessionPool();
    if (this.#sessions) return this.#sessions;
    let pool: SessionSource[] = [];
    if (Array.isArray(o.cookies)) {
      pool = o.cookies.filter((c) => c.trim() !== '').map((value) => ({ kind: 'input' as const, value }));
    } else if (typeof o.cookies === 'string' && o.cookies) {
      pool = [{ kind: 'input', value: o.cookies }];
    }
    this.#sessions = pool;
    return pool;
  }

  /** No cookies option: the cookie server's sessions, falling back to the bundled ones if it is unreachable. */
  async #defaultSessionPool(): Promise<SessionSource[]> {
    const server = this.#cookieServer();
    const fetched = server
      ? await getServerSessions(server, (error) =>
          this.#logger.warn(`Cookie server unavailable (${error.message}); using bundled sessions`),
        )
      : null;

    if (fetched && fetched.length > 0) {
      const signature = fetched.map((s) => s.id).join('\n');
      if (this.#sessions && this.#serverSignature === signature) return this.#sessions;
      const previous = this.#sessions?.[this.#sessionIndex % Math.max(this.#sessions.length, 1)];
      const pool = fetched.map((s) => ({ kind: 'header' as const, value: s.cookie, serverId: s.id }));
      const keptIndex = previous?.serverId ? pool.findIndex((p) => p.serverId === previous.serverId) : -1;
      // Start somewhere different per instance so a fleet of bots spreads over the accounts.
      this.#sessionIndex =
        keptIndex >= 0 ? keptIndex : pool.length > 1 ? Math.floor(Math.random() * pool.length) : 0;
      if (keptIndex < 0) this.#config = undefined;
      this.#sessions = pool;
      this.#serverSignature = signature;
      return pool;
    }

    // Unreachable server: keep the sessions we already have. An empty answer means nothing is available.
    if (this.#sessions && (fetched === null || this.#serverSignature === undefined)) return this.#sessions;
    const pool = bundledSessions().map((value) => ({ kind: 'header' as const, value }));
    this.#sessionIndex = pool.length > 1 ? Math.floor(Math.random() * pool.length) : 0;
    this.#config = undefined;
    this.#sessions = pool;
    this.#serverSignature = undefined;
    return pool;
  }

  /**
   * Run `work`; when the site refuses the current cookie session (bot check, login or age wall) and another
   * session is available, switch to it and try again. Each session is tried at most once per call. `url` is the
   * link the work is about: it decides which logins are in play (the site's own logins from the cookie server, the
   * YouTube ones, or your own list).
   */
  async #withSessionRotation<T>(work: () => Promise<T>, url?: string): Promise<T> {
    const logins = await this.#loginsFor(url);
    if (logins) return this.#rotateSiteLogins(logins, work);
    // The built-in sessions are YouTube's: another site's login wall is no reason to rotate or report them.
    const builtIn = this.#options.cookies === undefined && !this.#options.cookiesFromBrowser;
    if (builtIn && !isYouTubeInput(url)) return work();

    const pool = await this.#sessionPool();
    let remaining = pool.length - 1;
    for (;;) {
      const generation = this.#sessionGeneration;
      try {
        return await work();
      } catch (error) {
        if (!isSessionRefusal(error)) throw error;
        const refusedSession = pool[this.#sessionIndex % Math.max(pool.length, 1)];
        const server = this.#cookieServer();
        if (server && refusedSession?.serverId) {
          dropServerSession(server, refusedSession.serverId);
          reportRefusedSession(server, refusedSession.serverId, (error as Error).message);
        }
        if (remaining <= 0) throw error;
        remaining--;
        if (generation === this.#sessionGeneration) {
          this.#sessionGeneration++;
          this.#sessionIndex = (this.#sessionIndex + 1) % pool.length;
          this.#config = undefined;
          this.#logger.info(
            `Session refused (${(error as Error).message}); switching to cookie session ${this.#sessionIndex + 1}/${pool.length}`,
          );
        }
      }
    }
  }

  /**
   * One extraction with the session rotation of `#withSessionRotation`, plus a recovery for the failure that rotation
   * cannot see: YouTube answers a login with the video but *no formats* (the account is in YouTube's SABR-only
   * experiment, its cookies were rotated, or the host cannot solve YouTube's player challenge, which logged-in clients
   * need). That is no thrown error, so it used to slip through and fail later with "No downloadable formats".
   * Now: try the next logins (at most 3), then no login at all (yt-dlp's login-free clients need no challenge). When the
   * login-free request works, the logins that came back empty are reported to the cookie server, except when the
   * warnings blame this machine (no JS runtime, unsolved challenge), and YouTube links go login-free first for 10 minutes.
   */
  async #extractWithRecovery<T>(
    url: string,
    run: (url: string) => Promise<T>,
    videoOf: (result: T) => ExtractedVideo | undefined,
  ): Promise<T> {
    const builtIn = this.#options.cookies === undefined && !this.#options.cookiesFromBrowser;
    if (!builtIn || !isYouTubeInput(url)) return this.#withSessionRotation(() => run(url), url);

    const usable = (result: T): boolean => {
      const video = videoOf(result);
      return video === undefined || hasMediaFormats(video) || mayHaveNoFormats(video);
    };
    const withoutLogin = async (): Promise<T> => {
      this.#anonymousLinks.add(url);
      try {
        return await run(url);
      } finally {
        this.#anonymousLinks.delete(url);
      }
    };

    if (Date.now() < this.#anonymousUntil) {
      try {
        const result = await withoutLogin();
        if (usable(result)) return result;
      } catch (error) {
        if (isAbortLike(error)) throw error;
        // Fall through: the login may do better for this video (age-restricted, members, ...).
      }
    }

    const pool = await this.#sessionPool();
    const tried: SessionSource[] = [];
    let last: T | undefined;
    const attempts = Math.min(Math.max(pool.length, 1), 3);
    for (let attempt = 0; attempt < attempts; attempt++) {
      last = await this.#withSessionRotation(() => run(url), url);
      if (usable(last) || pool.length === 0) return last;
      const current = pool[this.#sessionIndex % pool.length];
      if (current) tried.push(current);
      if (attempt < attempts - 1) {
        this.#sessionGeneration++;
        this.#sessionIndex = (this.#sessionIndex + 1) % pool.length;
        this.#config = undefined;
        this.#logger.info(
          `YouTube sent no formats for this login; trying login ${this.#sessionIndex + 1}/${pool.length}`,
        );
      }
    }

    // Every login came back empty: ask YouTube without one.
    const video = videoOf(last as T);
    const warnings = video?.warnings ?? [];
    try {
      const plain = await withoutLogin();
      if (!usable(plain)) return last as T;
      this.#anonymousUntil = Date.now() + 10 * 60_000;
      this.#logger.info(
        'YouTube sent no formats for the logins but did for a plain request; going login-free for 10 minutes',
      );
      const server = this.#cookieServer();
      if (server && !blamesSolver(warnings)) {
        for (const session of tried) {
          if (!session.serverId) continue;
          dropServerSession(server, session.serverId);
          reportRefusedSession(
            server,
            session.serverId,
            'YouTube returned no downloadable formats for this login',
          );
        }
      }
      return plain;
    } catch (error) {
      if (isAbortLike(error)) throw error;
      if (video) {
        video.warnings = [...warnings, `Without a login YouTube answered: ${(error as Error).message}`];
      }
      return last as T;
    }
  }

  /** `#withSessionRotation` for a site that has its own logins on the cookie server. */
  async #rotateSiteLogins<T>(logins: SiteLogins, work: () => Promise<T>): Promise<T> {
    const server = this.#cookieServer();
    let remaining = logins.sessions.length - 1;
    for (;;) {
      const generation = logins.generation;
      const used = logins.sessions[logins.index % Math.max(logins.sessions.length, 1)];
      try {
        return await work();
      } catch (error) {
        if (!isSessionRefusal(error) || !used) throw error;
        if (server) {
          dropServerSession(server, used.id);
          reportRefusedSession(server, used.id, (error as Error).message);
        }
        if (remaining <= 0) throw error;
        remaining--;
        if (generation === logins.generation) {
          logins.generation++;
          logins.index = (logins.index + 1) % logins.sessions.length;
          this.#logger.info(
            `${logins.site} refused a login (${(error as Error).message}); switching to login ${logins.index + 1}/${logins.sessions.length}`,
          );
        }
      }
    }
  }

  #init(): Promise<{ extractor: Extractor; fetch: typeof fetch }> {
    this.#ready ??= (async () => {
      const options = this.#options;
      const fetchFn = await this.#baseFetch();
      if (options.extractor) return { extractor: options.extractor, fetch: fetchFn };
      const handle: EngineHandle = {
        binary: (signal) => this.#engineBinary(signal),
        config: (url) => this.#configFor(url),
        governor: this.#governor,
        logger: this.#logger,
      };
      await this.#engineConfig();
      return { extractor: new YtDlpExtractor(handle), fetch: fetchFn };
    })();
    this.#ready.catch(() => {
      this.#ready = undefined;
    });
    return this.#ready;
  }

  resolveFfmpeg(): Promise<ResolvedFfmpeg> {
    this.#ffmpeg ??= this.#baseFetch().then((fetchFn) =>
      resolveFfmpeg(this.#options.ffmpegPath, process.env, {
        cacheDir: this.#options.cacheDir,
        autoInstall: this.#options.ffmpegAutoInstall,
        fetch: fetchFn,
        logger: this.#logger,
      }),
    );
    this.#ffmpeg.catch(() => {
      this.#ffmpeg = undefined;
    });
    return this.#ffmpeg;
  }

  /**
   * Direct download links for a video or audio page, sorted best first:
   * `combined` (picture + sound), `video`, `audio`, `images`, and optionally `manifests`.
   */
  async getLinks(input: string, options: LinksOptions & { signal?: AbortSignal } = {}): Promise<LinksResult> {
    return buildLinks(await this.getInfo(input, { signal: options.signal }), options);
  }

  /** The yt-dlp binary in use (installing it first if needed). */
  async getEngine(): Promise<ResolvedYtDlp> {
    if (this.#options.extractor)
      throw new InvalidArgumentError('A custom extractor replaces the yt-dlp engine.');
    return this.#engineBinary();
  }

  /** Go back to the yt-dlp version that was installed before the last update (kept automatically). */
  async rollbackEngine(): Promise<ResolvedYtDlp> {
    const result = await rollbackYtDlp({ cacheDir: this.#options.cacheDir, logger: this.#logger });
    this.#binary = Promise.resolve(result);
    return result;
  }

  #galleryBinary(signal?: AbortSignal): Promise<ResolvedGalleryDl> {
    this.#gallery ??= this.#baseFetch().then((fetchFn) =>
      resolveGalleryDl({
        path: this.#options.gallerydlPath,
        cacheDir: this.#options.cacheDir,
        autoInstall: this.#options.gallerydlAutoInstall,
        autoUpdate: this.#options.gallerydlAutoUpdate ?? this.#options.ytdlpAutoUpdate,
        fetch: fetchFn,
        logger: this.#logger,
        signal,
      }),
    );
    this.#gallery.catch(() => {
      this.#gallery = undefined;
    });
    return this.#gallery;
  }

  /** The gallery-dl binary in use (installing it first if needed). */
  async getGalleryEngine(): Promise<ResolvedGalleryDl> {
    return this.#galleryBinary();
  }

  /** Update the managed gallery-dl now. */
  async updateGalleryEngine(
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<ResolvedGalleryDl & { updated: boolean; previous?: string }> {
    const result = await updateGalleryDl({
      cacheDir: this.#options.cacheDir,
      fetch: await this.#baseFetch(),
      logger: this.#logger,
      force: options.force,
      signal: options.signal,
    });
    this.#gallery = Promise.resolve({ path: result.path, source: result.source, version: result.version });
    return result;
  }

  /** Go back to the gallery-dl version installed before the last update. */
  async rollbackGalleryEngine(): Promise<ResolvedGalleryDl> {
    const result = await rollbackGalleryDl({ cacheDir: this.#options.cacheDir });
    this.#gallery = Promise.resolve(result);
    return result;
  }

  /**
   * List the pictures, videos and files on a gallery, post, profile or board page without downloading them.
   * Works on the sites gallery-dl supports (Instagram, Reddit, Pinterest, X, Imgur, DeviantArt, Pixiv, and hundreds more).
   */
  async images(url: string, options: ImagesOptions = {}): Promise<ImageList> {
    try {
      const engine = await this.#galleryBinary(options.signal);
      return await this.#withGalleryLogin(url, options, (login) =>
        listGallery(url, {
          binary: engine.path,
          proxy: this.#options.proxy,
          ...options,
          ...login,
        }),
      );
    } catch (error) {
      const info = await this.#pictureOnlyInfo(url, error, options.signal);
      if (!info) throw error;
      return pictureList(info);
    }
  }

  /**
   * Run a gallery-dl call with the cookie server's login for the link's site (Instagram, X, Pinterest, ...), switching
   * to the next login when the site refuses one. Your own `cookiesFile` / `cookiesFromBrowser` always wins.
   */
  async #withGalleryLogin<T>(
    url: string,
    own: { cookiesFile?: string; cookiesFromBrowser?: string },
    run: (login: { cookiesFile?: string }) => Promise<T>,
  ): Promise<T> {
    if (own.cookiesFile || own.cookiesFromBrowser) return run({});
    const logins = await this.#loginsFor(url);
    if (!logins) return run({});
    return this.#rotateSiteLogins(logins, async () => {
      const current = logins.sessions[logins.index % Math.max(logins.sessions.length, 1)];
      return run(current ? { cookiesFile: await this.#siteCookieFile(current) } : {});
    });
  }

  /**
   * The page behind `url` when it holds only pictures and gallery-dl cannot be used for it (it does not know the link,
   * or it cannot run on this machine). Undefined means: nothing to fall back to, report the gallery-dl error.
   */
  async #pictureOnlyInfo(url: string, error: unknown, signal?: AbortSignal): Promise<VideoInfo | undefined> {
    const unavailable = error instanceof UnsupportedUrlError || error instanceof GalleryDlNotFoundError;
    if (!unavailable || !/^https?:\/\//i.test(url)) return undefined;
    try {
      const info = await this.getInfo(url, { signal });
      return info.pictureOnly ? info : undefined;
    } catch (cause) {
      if (signal?.aborted) throw cause;
      return undefined;
    }
  }

  /** Save the best picture yt-dlp found on a picture-only page (the original size when the site lists it). */
  async #saveBestPicture(info: VideoInfo, options: DownloadImagesOptions): Promise<ImagesDownloadResult> {
    this.#logger.info(
      'gallery-dl cannot be used for this link here, saving the picture yt-dlp found instead.',
    );
    const dir = path.resolve(options.outputDir ?? process.cwd());
    try {
      const [saved] = await this.downloadThumbnails(info, {
        outputDir: dir,
        filename: '{extractor} {id}',
        ...(options.overwrite ? { overwrite: true } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (!saved) throw new NoSuitableFormatError('This link lists no pictures.');
      options.onFile?.(saved.path, 1);
      return { files: [saved.path], skipped: [], dir, count: 1, source: 'thumbnail' };
    } catch (error) {
      if (error instanceof FileExistsError) {
        const existing = String(error.details?.path ?? '');
        return { files: [], skipped: existing ? [existing] : [], dir, count: 1, source: 'thumbnail' };
      }
      throw error;
    }
  }

  /** Download every picture on a gallery page into `outputDir` (default: the current folder). */
  async downloadImages(url: string, options: DownloadImagesOptions = {}): Promise<ImagesDownloadResult> {
    try {
      const engine = await this.#galleryBinary(options.signal);
      const result = await this.#withGalleryLogin(url, options, (login) =>
        downloadGallery(url, {
          binary: engine.path,
          proxy: this.#options.proxy,
          ...options,
          ...login,
          outputDir: options.outputDir ?? process.cwd(),
        }),
      );
      return { ...result, count: result.files.length + result.skipped.length, source: 'gallery-dl' };
    } catch (error) {
      const info = await this.#pictureOnlyInfo(url, error, options.signal);
      if (!info) throw error;
      return this.#saveBestPicture(info, options);
    }
  }

  /**
   * One call for any link: videos and audio go through yt-dlp; picture posts (a Pinterest pin, an Instagram photo or
   * carousel) and pages yt-dlp does not know (galleries, boards, profiles) are handed to gallery-dl.
   */
  async downloadAny(url: string, options: DownloadAnyOptions = {}): Promise<AnyDownloadResult> {
    const { images, ...mediaOptions } = options;
    const pictures = async (reason: unknown): Promise<AnyDownloadResult> => {
      this.#logger.info('This link holds pictures, using the picture engine (gallery-dl) …');
      try {
        const result = await this.downloadImages(url, {
          ...images,
          outputDir: images?.outputDir ?? mediaOptions.outputDir,
          signal: mediaOptions.signal,
          ...(mediaOptions.overwrite && images?.overwrite === undefined ? { overwrite: true } : {}),
        });
        if (result.count === 0) throw reason;
        return { kind: 'images', result };
      } catch (galleryError) {
        if (galleryError instanceof UnsupportedUrlError) throw reason; // neither engine knows this site
        throw galleryError;
      }
    };
    const isWeb = /^https?:\/\//i.test(url);

    let target: ResolvedTarget;
    try {
      target = await this.resolve(url, { signal: mediaOptions.signal });
    } catch (error) {
      const unknown = error instanceof UnsupportedUrlError || error instanceof NoSuitableFormatError;
      if (unknown && isWeb) return pictures(error);
      throw error;
    }
    if (target.kind === 'playlist') {
      if (target.playlist.hasPictures && isWeb) {
        return pictures(new NoSuitableFormatError('This post holds pictures, not a single video.'));
      }
      throw new InvalidArgumentError(`This is a playlist or channel link, not a single video: ${url}`, {
        hint: 'Use downloadMany() (or getPlaylist()) for playlists and channels.',
      });
    }
    if (target.info.pictureOnly && isWeb) {
      return pictures(new NoSuitableFormatError('This link has no video or audio, only pictures.'));
    }
    try {
      return { kind: 'media', result: await this.download(target.info, mediaOptions) };
    } catch (error) {
      // gallery-dl has no YouTube support: keep yt-dlp's explanation instead of trying a second engine for nothing.
      if (error instanceof NoSuitableFormatError && isWeb && !isYouTubeInput(url)) return pictures(error);
      throw error;
    }
  }

  /** Make a GIF from part of a video file. */
  async makeGif(input: string, options: GifOptions = {}): Promise<ImageToolResult> {
    return videoToGif((await this.resolveFfmpeg()).path, input, options);
  }

  /** Save one frame of a video as a picture. */
  async extractFrame(input: string, options: FrameOptions = {}): Promise<ImageToolResult> {
    return extractFrame((await this.resolveFfmpeg()).path, input, options);
  }

  /** Convert or resize a picture (jpg, png, webp, gif, bmp). */
  async convertImage(input: string, options: ConvertImageOptions): Promise<ImageToolResult> {
    return convertImage((await this.resolveFfmpeg()).path, input, options);
  }

  /** Update the managed yt-dlp now (YouTube and other sites change often). */
  async updateEngine(
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<ResolvedYtDlp & { updated: boolean; previous?: string }> {
    const result = await updateYtDlp({
      cacheDir: this.#options.cacheDir,
      channel: this.#channel,
      fetch: await this.#baseFetch(),
      logger: this.#logger,
      force: options.force,
      signal: options.signal,
    });
    this.#binary = Promise.resolve({ path: result.path, source: result.source, version: result.version });
    return result;
  }

  async describeExtractor(): Promise<Record<string, string>> {
    const { extractor } = await this.#init();
    return extractor.describe();
  }

  /** Names of every site yt-dlp can extract from (1,700+ and counting). */
  async sites(options: { signal?: AbortSignal } = {}): Promise<string[]> {
    const { extractor } = await this.#init();
    if (!extractor.listSites)
      throw new InvalidArgumentError(`The ${extractor.name} extractor cannot list sites.`);
    return extractor.listSites(options.signal);
  }

  async getInfo(input: string, options: { signal?: AbortSignal } = {}): Promise<VideoInfo> {
    return this.#toInfo(await this.#extract(normalizeInput(input), options.signal));
  }

  /** yt-dlp's complete info dict for a link: every field the site offers, not just streamfetch-dl's model. */
  async getRawInfo(input: string, options: { signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    const extracted = await this.#extract(normalizeInput(input), options.signal);
    if (!extracted.raw) throw new InvalidArgumentError('This extractor does not provide raw info.');
    return extracted.raw;
  }

  /**
   * Open any link into a tree: a video is one item; a playlist, channel (with its Videos/Shorts/Live/Playlists tabs),
   * album, user page, season or search is a group of items and sub-groups.
   * `depth` opens linked sub-groups too (0 = only this page, default 0, at most 3).
   */
  async extract(input: string, options: ExtractOptions = {}): Promise<ExtractTree> {
    const { extractor } = await this.#init();
    if (!extractor.getTree)
      throw new InvalidArgumentError('This extractor cannot list the structure of a link.');
    const url = normalizeInput(input);
    const raw = await extractor.getTree(url, {
      signal: options.signal,
      ...(options.items ? { items: options.items } : {}),
    });
    const tree = buildTree(raw);
    const maxDepth = Math.min(Math.max(options.depth ?? 0, 0), 3);
    const budget = { requests: Math.min(Math.max(options.maxRequests ?? 25, 1), 100) };
    const expand = async (group: MediaGroup, level: number): Promise<void> => {
      if (level >= maxDepth) return;
      const pending = unloadedGroups(group).filter((g) => g !== group && g.url);
      for (const child of pending) {
        if (budget.requests <= 0) return;
        budget.requests -= 1;
        throwIfAborted(options.signal);
        try {
          const sub = buildTree(await extractor.getTree!(child.url!, { signal: options.signal }));
          if (sub.root.kind === 'group') {
            child.entries = sub.root.entries;
            child.loaded = true;
            if (sub.root.count !== undefined) child.count = sub.root.count;
            await expand(child, level + 1);
          }
        } catch (error) {
          if (options.signal?.aborted) throw error;
          this.#logger.warn(`Could not open ${child.url}: ${(error as Error).message}`);
        }
      }
    };
    if (tree.root.kind === 'group') await expand(tree.root, 0);
    return { root: tree.root, totals: countNodes(tree.root) };
  }

  async getPlaylist(
    input: string,
    options: { signal?: AbortSignal; items?: string } = {},
  ): Promise<PlaylistInfo> {
    const { extractor } = await this.#init();
    const url = normalizeInput(input);
    return this.#withSessionRotation(() => extractor.getPlaylist(url, options), url);
  }

  /** Find out in one request whether a link is a single video or a playlist/channel/search. */
  async resolve(input: string, options: ResolveOptions = {}): Promise<ResolvedTarget> {
    const url = normalizeInput(input);
    const { extractor } = await this.#init();
    if (extractor.resolve) {
      const target = await this.#extractWithRecovery(
        url,
        (u) => extractor.resolve!(u, options),
        (t) => (t.kind === 'video' ? t.video : undefined),
      );
      if (target.kind === 'playlist') return target;
      this.#remember(url, target.video);
      return { kind: 'video', info: this.#toInfo(target.video) };
    }
    const parsed = parseTarget(url);
    if (parsed.playlistId && (!parsed.videoId || options.playlist)) {
      return { kind: 'playlist', playlist: await extractor.getPlaylist(url, options) };
    }
    return { kind: 'video', info: await this.getInfo(url, options) };
  }

  /** Search a site (YouTube by default). Returns entries you can pass to `getInfo`/`download`. */
  async search(
    query: string,
    options: { limit?: number; site?: string; signal?: AbortSignal } = {},
  ): Promise<PlaylistInfo> {
    if (typeof query !== 'string' || !query.trim())
      throw new InvalidArgumentError('Type something to search for.');
    if (options.limit !== undefined && !(Number.isInteger(options.limit) && options.limit >= 1)) {
      throw new InvalidArgumentError(
        `Invalid limit: ${JSON.stringify(options.limit)}. Use a whole number from 1.`,
      );
    }
    const { extractor } = await this.#init();
    if (!extractor.search) throw new InvalidArgumentError(`The ${extractor.name} extractor cannot search.`);
    return this.#withSessionRotation(() => extractor.search!(query, options));
  }

  #remember(url: string, video: ExtractedVideo): void {
    this.#extractions.delete(url);
    this.#extractions.set(url, { video, at: Date.now() });
    while (this.#extractions.size > EXTRACTION_CACHE_SIZE) {
      this.#extractions.delete(this.#extractions.keys().next().value as string);
    }
  }

  /** Reuse fresh extractions; a stale or refused stream always triggers a new request. */
  async #extract(url: string, signal?: AbortSignal, fresh = false): Promise<ExtractedVideo> {
    throwIfAborted(signal);
    const { extractor } = await this.#init();
    if (!fresh) {
      const cached = this.#extractions.get(url);
      if (cached && isFresh(cached)) return cached.video;
    }
    const video = await this.#extractWithRecovery(
      url,
      (u) => extractor.getVideo(u, { signal }),
      (v) => v,
    );
    this.#remember(url, video);
    return video;
  }

  #toInfo(extracted: ExtractedVideo): VideoInfo {
    const { info: base } = extracted;
    // Callers get their own copies, so mutating a result cannot corrupt the cache.
    const formats = base.formats.map((f) => ({ ...f }));
    const info: VideoInfo = {
      ...base,
      formats,
      chapters: base.chapters.map((c) => ({ ...c })),
      thumbnails: base.thumbnails.map((t) => ({ ...t })),
      subtitles: base.subtitles.map((s) => ({ ...s, formats: [...s.formats] })),
      keywords: [...base.keywords],
      qualities: buildQualities(formats, base.durationSec),
      audioQualities: buildAudioQualities(formats, base.durationSec),
      ...(extracted.warnings?.length ? { warnings: [...extracted.warnings] } : {}),
    };
    this.#raw.set(info, extracted);
    return info;
  }

  /** Re-extract foreign info objects and those with expiring stream URLs. */
  async #extractedFor(
    info: VideoInfo,
    signal?: AbortSignal,
  ): Promise<{ info: VideoInfo; extracted: ExtractedVideo }> {
    const known = this.#raw.get(info);
    const expiries = info.formats.map((f) => urlExpiresAt(f.url)).filter((t): t is number => t !== undefined);
    const expiresAt = expiries.length ? Math.min(...expiries) : Number.POSITIVE_INFINITY;
    if (known && expiresAt - Date.now() > URL_EXPIRY_MARGIN_MS) return { info, extracted: known };
    if (known) this.#logger.debug(`stream URLs for ${info.id} expire soon; extracting fresh ones`);
    const fresh = this.#toInfo(await this.#extract(normalizeInput(info.url || info.id), signal, true));
    return { info: fresh, extracted: this.#raw.get(fresh) as ExtractedVideo };
  }

  async #engineFor(override: DownloadEngine | undefined): Promise<'ytdlp' | 'direct'> {
    const wanted = override ?? this.#options.engine ?? 'auto';
    if (wanted === 'direct') return 'direct';
    if (wanted === 'ytdlp') {
      if (this.#options.extractor)
        throw new InvalidArgumentError('engine "ytdlp" cannot be used together with a custom extractor.');
      return 'ytdlp';
    }
    return this.#options.extractor ? 'direct' : 'ytdlp';
  }

  async download(input: string | VideoInfo, options: DownloadOptions = {}): Promise<DownloadResult> {
    assertDownloadOptions(options);
    await ensureWritableDir(options.outputDir ?? process.cwd());
    const started = Date.now();
    const { signal } = options;
    let info = typeof input === 'string' ? await this.getInfo(input, { signal }) : input;
    if (info.isUpcoming) throw new LiveStreamError('This live stream or premiere has not started yet');
    if (info.pictureOnly) {
      throw new NoSuitableFormatError('This link has no video or audio, only pictures.', {
        hint: 'Save the pictures with downloadAny() or downloadImages() (command line: `streamfetch-dl <url>` or `streamfetch-dl images <url>`).',
      });
    }
    const native = Boolean(options.native || options.formatSelector || (info.isLive && options.live));
    if (info.isLive && !options.live) throw new LiveStreamError();
    const resolved = await this.#extractedFor(info, signal);
    info = resolved.info;
    if (native) return this.#downloadNative(info, resolved.extracted, options, started);

    const engine = await this.#engineFor(options.engine);
    const candidates = engine === 'direct' ? info.formats.filter(isDirectDownloadable) : info.formats;
    const selected = selectFor(info, candidates, options);
    if (selected.kind === 'image') {
      return this.#downloadImage(info, resolved.extracted, selected, engine, options, started);
    }
    let plan: VideoPlan | AudioPlan = selected;
    const range = resolveRange(options.range, info.durationSec);
    if (plan.kind === 'audio' && plan.passthrough && range && !REMUXABLE_AUDIO.has(plan.ext)) {
      plan = { ...plan, format: 'm4a', ext: 'm4a', transcode: true, passthrough: false } as AudioPlan;
    }
    const embedSubs =
      plan.kind === 'video' &&
      options.subtitles !== undefined &&
      (options.subtitles.mode === 'embed' || options.subtitles.mode === 'both');
    const needsFfmpeg = plan.kind === 'video' || !plan.passthrough || range !== undefined || embedSubs;
    const ffmpeg = needsFfmpeg ? await this.resolveFfmpeg() : undefined;
    if (ffmpeg) plan = (await this.#ensureEncoders(plan, ffmpeg, info, options)) as VideoPlan | AudioPlan;

    const warnings = [...plan.warnings];
    for (const message of warnings) this.emit('warning', { videoId: info.id, code: 'SELECTION', message });

    const ext =
      plan.kind === 'video'
        ? plan.container
        : range && plan.passthrough
          ? plan.ext === 'webm'
            ? 'opus'
            : plan.ext
          : plan.ext;
    const outputPath = this.#outputPath(info, plan, ext, options);
    if (await pathExists(outputPath)) {
      if (options.skipExisting) {
        return this.#result(info, plan, outputPath, ext, await fileSize(outputPath), started, warnings, true);
      }
      if (!options.overwrite) throw new FileExistsError(outputPath);
    }

    const ids = plan.kind === 'video' ? [plan.video.id, plan.audio?.id] : [plan.audio.id];
    const tempDir = await this.#createTempDir(info, `${ids.join(',')}|${ext}`);
    try {
      const report = this.#progressReporter(info.id, options);
      const tracks: Track[] = [];
      if (plan.kind === 'video') {
        tracks.push({
          format: plan.video,
          stage: 'video',
          file: path.join(tempDir, trackName('video', plan.video)),
        });
        if (plan.audio)
          tracks.push({
            format: plan.audio,
            stage: 'audio',
            file: path.join(tempDir, trackName('audio', plan.audio)),
          });
      } else {
        tracks.push({
          format: plan.audio,
          stage: 'audio',
          file: path.join(tempDir, trackName('audio', plan.audio)),
        });
      }
      await this.#downloadTracks(info, resolved.extracted, tracks, tempDir, engine, options, report);

      let subtitleSources: { lang: string; file: string }[] = [];
      if (options.subtitles && options.subtitles.languages.length > 0) {
        subtitleSources = await this.#fetchSubtitles(info, resolved.extracted, tempDir, options, warnings);
      }
      const mode = options.subtitles?.mode ?? 'file';
      const embedList = plan.kind === 'video' && (mode === 'embed' || mode === 'both') ? subtitleSources : [];

      let finalTemp: string;
      if (plan.kind === 'audio' && plan.passthrough && !range) {
        finalTemp = (tracks[0] as Track).file;
      } else {
        finalTemp = path.join(tempDir, `output.${ext}`);
        await this.#runFfmpegStep(
          info,
          plan,
          tracks,
          finalTemp,
          ext,
          range,
          tempDir,
          options,
          report,
          warnings,
          embedList,
        );
      }

      throwIfAborted(signal);
      if (!options.overwrite && (await pathExists(outputPath))) throw new FileExistsError(outputPath);
      await moveFile(finalTemp, outputPath, Boolean(options.overwrite));

      const subtitleFiles: string[] = [];
      if (subtitleSources.length && (mode === 'file' || mode === 'both' || plan.kind === 'audio')) {
        const base = outputPath.slice(0, outputPath.length - ext.length - 1);
        for (const sub of subtitleSources) {
          const target = `${base}.${sanitizeFilename(sub.lang)}.srt`;
          await copyFile(sub.file, target);
          subtitleFiles.push(target);
        }
      }
      const size = (await stat(outputPath)).size;
      report('done', size, size, true);
      const result = this.#result(info, plan, outputPath, ext, size, started, warnings, false);
      if (subtitleFiles.length) result.subtitleFiles = subtitleFiles;
      return result;
    } finally {
      this.#activeTempDirs.delete(tempDir);
      await removeQuietly(tempDir);
    }
  }

  /** Hand the whole job to yt-dlp (its merge, post-processors and every flag you pass via `ytdlpArgs`). */
  async #downloadNative(
    info: VideoInfo,
    extracted: ExtractedVideo,
    options: DownloadOptions,
    started: number,
  ): Promise<DownloadResult> {
    const { signal } = options;
    if (!extracted.raw || this.#options.extractor) {
      throw new InvalidArgumentError('Native mode needs the yt-dlp engine.');
    }
    const warnings: string[] = [];
    const binary = await this.#engineBinary(signal);
    const config = await this.#configFor(info.url);
    const audioOnly = options.type === 'audio';
    let plan: VideoPlan | AudioPlan | undefined;
    let selector = options.formatSelector;
    if (!selector) {
      const chosen = selectFor(info, info.formats, options);
      if (chosen.kind === 'image') {
        return this.#downloadImage(
          info,
          extracted,
          chosen,
          await this.#engineFor(options.engine),
          options,
          started,
        );
      }
      plan = chosen;
      warnings.push(...plan.warnings);
      const safe = (id: string) => /^[\w.-]+$/.test(id);
      if (plan.kind === 'video') {
        const ids = [plan.video.id, plan.audio?.id].filter((id): id is string => Boolean(id));
        selector = ids.every(safe) ? ids.join('+') : 'bv*+ba/b';
      } else {
        selector = safe(plan.audio.id) ? plan.audio.id : 'ba/b';
      }
    }
    const container = plan?.kind === 'video' ? plan.container : options.container;
    const name = renderTemplate(options.filename ?? DEFAULT_FILENAME_TEMPLATE, {
      title: info.title,
      id: info.id,
      author: info.author,
      channel: info.author,
      extractor: info.extractor,
      date: info.uploadDate?.slice(0, 10),
    });
    const outDir = path.resolve(options.outputDir ?? process.cwd());
    await mkdir(outDir, { recursive: true });

    const tempDir = await this.#createTempDir(info, `native|${selector}`);
    try {
      const infoFile = await writeInfoFile(path.join(tempDir, 'info.json'), extracted.raw);
      const args = [
        '--load-info-json',
        infoFile,
        '--no-playlist',
        '-f',
        selector,
        '-o',
        `${templateEscape(path.join(outDir, name))}.%(ext)s`,
        '--print',
        'after_move:FP%(filepath)s',
        '--progress',
        options.overwrite ? '--force-overwrites' : '--no-overwrites',
      ];
      if (audioOnly) {
        const format = options.audioFormat ?? 'm4a';
        args.push('-x', '--audio-format', format === 'original' ? 'best' : format);
        if (options.audioBitrate) args.push('--audio-quality', options.audioBitrate.replace(/k$/i, 'K'));
      } else if (container) {
        args.push('--merge-output-format', container);
      }
      if (options.embedMetadata ?? true) args.push('--embed-metadata', '--embed-chapters');
      if (options.embedThumbnail ?? audioOnly) args.push('--embed-thumbnail');
      const range = resolveRange(options.range, info.durationSec);
      if (range) {
        const end = range.endSec ?? 'inf';
        args.push('--download-sections', `*${range.startSec ?? 0}-${end}`);
      }
      if (options.subtitles?.languages.length) {
        args.push(
          '--write-subs',
          '--sub-langs',
          options.subtitles.languages.join(','),
          '--convert-subs',
          'srt',
        );
        if (options.subtitles.auto) args.push('--write-auto-subs');
        if (options.subtitles.mode === 'embed' || options.subtitles.mode === 'both')
          args.push('--embed-subs');
      }
      if (typeof options.live === 'object' && options.live.fromStart) args.push('--live-from-start');
      if (options.chunkSize) args.push('--http-chunk-size', String(options.chunkSize));
      args.push('--retries', String(options.retries ?? 5)); // documented default; yt-dlp's own is 10
      args.push(...(options.ytdlpArgs ?? []));

      const report = this.#progressReporter(info.id, options);
      const run = await runDownload({
        binary,
        config,
        args,
        signal,
        logger: this.#logger,
        onProgress: (p) => report('video', p.bytes, p.total),
        onRetry: (reason) =>
          this.emit('retry', { videoId: info.id, stage: 'video', attempt: 1, reason, delayMs: 0 }),
      });
      const finalPath = run.files.at(-1);
      if (!finalPath || !(await pathExists(finalPath))) {
        throw new YtDlpError('yt-dlp finished but reported no output file.', {
          hint: 'Re-run with --verbose to see what yt-dlp did; a --no-overwrites skip or custom args may be the cause.',
        });
      }
      const size = (await stat(finalPath)).size;
      report('done', size, size, true);
      const ext = path.extname(finalPath).slice(1);
      const result: DownloadResult = {
        path: finalPath,
        sizeBytes: size,
        container: ext,
        info,
        durationMs: Date.now() - started,
        warnings,
      };
      if (plan?.kind === 'video') {
        result.video = plan.video;
        if (plan.audio) result.audio = plan.audio;
      } else if (plan) {
        result.audio = plan.audio;
      }
      return result;
    } finally {
      this.#activeTempDirs.delete(tempDir);
      await removeQuietly(tempDir);
    }
  }

  /** Preserve input order; individual failures do not stop the batch, but aborts do. */
  async downloadMany(
    inputs: string[],
    options: DownloadOptions & {
      concurrency?: number;
      /** Treat video links that also carry a playlist as the playlist. */
      playlist?: boolean;
      /** yt-dlp `--playlist-items` spec applied to every playlist. */
      playlistItems?: string;
      onItemDone?: (item: BatchItemResult) => void;
    } = {},
  ): Promise<BatchItemResult[]> {
    const { concurrency = 2, onItemDone, playlist, playlistItems, ...downloadOptions } = options;
    // Look every link up first (a few at a time); a link that cannot be resolved becomes a failed item, not a failed batch.
    const resolved = await runQueue(
      inputs,
      concurrency,
      (input) =>
        this.resolve(input, { signal: downloadOptions.signal, playlist, items: playlistItems }).then(
          (target) => ({ input, target }),
        ),
      downloadOptions.signal,
    );
    const jobs: { input: string; url: string; error?: unknown }[] = [];
    const seen = new Set<string>();
    resolved.forEach((outcome, index) => {
      const input = inputs[index] as string;
      if (!outcome.ok) {
        jobs.push({ input, url: input, error: outcome.error });
        return;
      }
      const { target } = outcome.value;
      const list =
        target.kind === 'video'
          ? [{ input, url: target.info.url || normalizeInput(input) }]
          : target.playlist.entries.map((e) => ({ input: e.url, url: e.url }));
      if (list.length === 0) {
        jobs.push({ input, url: input, error: new InvalidArgumentError(`Nothing to download at ${input}.`) });
        return;
      }
      for (const job of list) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
    });

    const settled = await runQueue(
      jobs,
      concurrency,
      async ({ url, error }) => {
        if (error) throw error;
        return this.download(url, downloadOptions);
      },
      downloadOptions.signal,
    );
    return settled.map((outcome, index) => {
      const input = (jobs[index] as { input: string }).input;
      const item: BatchItemResult = outcome.ok
        ? { input, ok: true, result: outcome.value }
        : {
            input,
            ok: false,
            error: outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error)),
          };
      onItemDone?.(item);
      return item;
    });
  }

  /** Stream one existing format without ffmpeg; separate tracks are not merged. */
  async stream(input: string | VideoInfo, options: StreamOptions = {}): Promise<StreamFetchStream> {
    assertDownloadOptions(options);
    const { signal } = options;
    const initial = typeof input === 'string' ? await this.getInfo(input, { signal }) : input;
    const { info, extracted } = await this.#extractedFor(initial, signal);
    const engine = await this.#engineFor(options.engine);
    const pool = (engine === 'direct' ? info.formats.filter(isDirectDownloadable) : info.formats).filter(
      (f) => f.kind !== 'image',
    );
    const wantedId = options.formatId ?? (options.itag !== undefined ? String(options.itag) : undefined);

    let format: MediaFormat;
    if (wantedId !== undefined) {
      const found = pool.find((f) => f.id === wantedId);
      if (!found) throw new InvalidArgumentError(`Format ${wantedId} is not available for streaming.`);
      format = found;
    } else if ((options.type ?? 'audio') === 'audio') {
      const plan = selectFor(info, pool, {
        type: 'audio',
        audioFormat: 'original',
        ...(options.audioLanguage ? { audioLanguage: options.audioLanguage } : {}),
      });
      format = plan.kind === 'audio' ? plan.audio : (plan as VideoPlan).video;
    } else {
      const muxed = pool.filter((f) => f.kind === 'muxed');
      if (muxed.length === 0) {
        throw new NoSuitableFormatError(
          'No combined (progressive) video stream is available for this video.',
          {
            hint: 'Use download() to fetch and merge separate video and audio streams.',
          },
        );
      }
      const plan = selectFormats(muxed, {
        type: 'video',
        quality: options.quality ?? 'best',
        container: 'mkv',
      }) as VideoPlan;
      format = plan.video;
    }

    if (engine === 'ytdlp') {
      if (!extracted.raw) throw new InvalidArgumentError('This extractor does not support yt-dlp streaming.');
      const binary = await this.#engineBinary(signal);
      const config = await this.#configFor(info.url);
      const dir = await this.#createTempDir(info, `stream|${format.id}|${Date.now()}`);
      const infoFile = await writeInfoFile(
        path.join(dir, 'info.json'),
        singleFormatInfo(extracted.raw, format.id),
      );
      const readable = streamFormat({ binary, config, infoFile, signal, logger: this.#logger });
      const cleanup = () => {
        this.#activeTempDirs.delete(dir);
        void removeQuietly(dir);
      };
      readable.once('close', cleanup);
      return Object.assign(readable, { format, info });
    }

    const { fetch: fetchFn } = await this.#init();
    const generator = fetchMediaChunks({
      source: this.#mediaSource(info, format, signal),
      chunkSize: options.chunkSize ?? DEFAULT_CHUNK_SIZE,
      retries: options.retries ?? DEFAULT_RETRIES,
      fetch: fetchFn,
      ...(signal ? { signal } : {}),
      onRetry: (r) =>
        this.emit('retry', { videoId: info.id, stage: format.kind === 'audio' ? 'audio' : 'video', ...r }),
    });
    const readable = Readable.from(generator, { objectMode: false });
    return Object.assign(readable, { format, info });
  }

  async #downloadImage(
    info: VideoInfo,
    extracted: ExtractedVideo,
    plan: ImagePlan,
    engine: 'ytdlp' | 'direct',
    options: DownloadOptions,
    started: number,
  ): Promise<DownloadResult> {
    const { image } = plan;
    const ext = plan.ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
    const name = renderTemplate(
      options.filename ?? DEFAULT_FILENAME_TEMPLATE,
      {
        title: info.title,
        id: info.id,
        author: info.author,
        channel: info.author,
        extractor: info.extractor,
        height: image.height,
        quality: image.qualityLabel,
        formatId: image.id,
        itag: image.id,
        date: info.uploadDate?.slice(0, 10),
        container: ext,
      },
      ext,
    );
    const outputPath = path.resolve(options.outputDir ?? process.cwd(), `${name}.${ext}`);
    const done = (size: number, skipped: boolean): DownloadResult => {
      const result: DownloadResult = {
        path: outputPath,
        sizeBytes: size,
        container: ext,
        image,
        info,
        durationMs: Date.now() - started,
        warnings: plan.warnings,
      };
      if (skipped) result.skipped = true;
      return result;
    };
    if (await pathExists(outputPath)) {
      if (options.skipExisting) return done(await fileSize(outputPath), true);
      if (!options.overwrite) throw new FileExistsError(outputPath);
    }
    const tempDir = await this.#createTempDir(info, `image|${image.id}|${ext}`);
    try {
      const report = this.#progressReporter(info.id, options);
      const track: Track = {
        format: image,
        stage: 'video',
        file: path.join(tempDir, trackName('video', image)),
      };
      await this.#downloadTracks(info, extracted, [track], tempDir, engine, options, report);
      throwIfAborted(options.signal);
      await mkdir(path.dirname(outputPath), { recursive: true });
      await moveFile(track.file, outputPath, Boolean(options.overwrite));
      const size = (await stat(outputPath)).size;
      report('done', size, size, true);
      return done(size, false);
    } finally {
      this.#activeTempDirs.delete(tempDir);
      await removeQuietly(tempDir);
    }
  }

  /**
   * Save formats exactly as the site serves them: every resolution, codec, audio track and picture, each as its
   * own file (no merging, no re-encoding). `formats: 'all'` gets everything `getInfo().formats` lists.
   */
  async downloadFormats(
    input: string | VideoInfo,
    options: FormatDownloadOptions = {},
  ): Promise<FormatDownloadResult[]> {
    const { signal } = options;
    const initial = typeof input === 'string' ? await this.getInfo(input, { signal }) : input;
    const { info, extracted } = await this.#extractedFor(initial, signal);
    const engine = await this.#engineFor(options.engine);
    const available = engine === 'direct' ? info.formats.filter(isDirectDownloadable) : info.formats;
    let chosen: MediaFormat[];
    if (Array.isArray(options.formats)) {
      chosen = options.formats.map((id) => {
        const found = available.find((f) => f.id === id);
        if (!found) {
          throw new InvalidArgumentError(
            `Format ${id} is not available. Available format ids: ${available.map((f) => f.id).join(', ')}`,
          );
        }
        return found;
      });
    } else {
      chosen = available.filter((f) => !options.kinds || options.kinds.includes(f.kind));
    }
    if (chosen.length === 0) throw new NoSuitableFormatError('No formats matched.');

    const outDir = path.resolve(options.outputDir ?? process.cwd());
    await mkdir(outDir, { recursive: true });
    const report = this.#progressReporter(info.id, options as DownloadOptions);
    const tempDir = await this.#createTempDir(info, `formats|${chosen.map((f) => f.id).join(',')}`);
    try {
      const settled = await runQueue(
        chosen,
        Math.max(1, options.concurrency ?? 2),
        async (format, index): Promise<FormatDownloadResult> => {
          const ext = format.container.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
          const name = renderTemplate(options.filename ?? '{title} [{id}] [{formatId}]', {
            title: info.title,
            id: info.id,
            author: info.author,
            channel: info.author,
            extractor: info.extractor,
            height: format.height,
            fps: format.fps,
            quality: format.qualityLabel,
            formatId: format.id,
            itag: format.id,
            kind: format.kind,
            date: info.uploadDate?.slice(0, 10),
            container: ext,
          });
          const outputPath = path.join(outDir, `${name}.${ext}`);
          if (await pathExists(outputPath)) {
            if (options.skipExisting) {
              return {
                format,
                ok: true,
                path: outputPath,
                skipped: true,
                sizeBytes: await fileSize(outputPath),
              };
            }
            if (!options.overwrite) throw new FileExistsError(outputPath);
          }
          const file = path.join(tempDir, `f${index}.${ext}`);
          const track: Track = { format, stage: format.kind === 'audio' ? 'audio' : 'video', file };
          if (engine === 'ytdlp') {
            await this.#downloadTrackYtDlp(
              info,
              extracted,
              track,
              tempDir,
              options as DownloadOptions,
              report,
              signal ?? new AbortController().signal,
            );
          } else {
            await this.#downloadTrackDirect(
              info,
              track,
              options as DownloadOptions,
              report,
              signal ?? new AbortController().signal,
            );
          }
          await moveFile(file, outputPath, Boolean(options.overwrite));
          return { format, ok: true, path: outputPath, sizeBytes: (await stat(outputPath)).size };
        },
        signal,
      );
      throwIfAborted(signal);
      return settled.map((outcome, index) =>
        outcome.ok
          ? outcome.value
          : {
              format: chosen[index] as MediaFormat,
              ok: false,
              error: outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error)),
            },
      );
    } finally {
      this.#activeTempDirs.delete(tempDir);
      await removeQuietly(tempDir);
    }
  }

  /** Save the video's preview images: the best one, or every size and format the site lists (`all: true`). */
  async downloadThumbnails(
    input: string | VideoInfo,
    options: ThumbnailDownloadOptions = {},
  ): Promise<ThumbnailDownloadResult[]> {
    const { signal } = options;
    const info = typeof input === 'string' ? await this.getInfo(input, { signal }) : input;
    const list = options.all ? info.thumbnails : info.thumbnails.slice(0, 1);
    if (list.length === 0) throw new NoSuitableFormatError('This link lists no thumbnails.');
    const { fetch: fetchFn } = await this.#init();
    const outDir = path.resolve(options.outputDir ?? process.cwd());
    await mkdir(outDir, { recursive: true });
    const results: ThumbnailDownloadResult[] = [];
    const seen = new Set<string>();
    for (const [index, thumb] of list.entries()) {
      if (seen.has(thumb.url)) continue;
      seen.add(thumb.url);
      throwIfAborted(signal);
      const timeout = AbortSignal.timeout(THUMBNAIL_TIMEOUT_MS);
      const response = await fetchFn(thumb.url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) throw new NetworkError(`Thumbnail request failed: HTTP ${response.status}`);
      const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
      const fromType = /^image\/([a-z0-9.+-]+)$/
        .exec(type)?.[1]
        ?.replace('jpeg', 'jpg')
        .replace('svg+xml', 'svg');
      const fromUrl = /\.([a-z0-9]{3,4})(?:[?#]|$)/i.exec(new URL(thumb.url).pathname)?.[1]?.toLowerCase();
      const ext = fromType ?? fromUrl ?? 'jpg';
      const base = renderTemplate(options.filename ?? '{title} [{id}] thumbnail', {
        title: info.title,
        id: info.id,
        author: info.author,
        channel: info.author,
        extractor: info.extractor,
        height: thumb.height || undefined,
        date: info.uploadDate?.slice(0, 10),
        container: ext,
      });
      const outputPath = path.join(outDir, `${base}${list.length > 1 ? `-${index + 1}` : ''}.${ext}`);
      if (!options.overwrite && (await pathExists(outputPath))) throw new FileExistsError(outputPath);
      const bytes = new Uint8Array(await response.arrayBuffer());
      await writeFile(outputPath, bytes);
      results.push({
        path: outputPath,
        url: thumb.url,
        width: thumb.width,
        height: thumb.height,
        sizeBytes: bytes.length,
      });
    }
    return results;
  }

  /** Falls back to m4a when the ffmpeg build lacks the encoder for the requested audio format. */
  async #ensureEncoders(
    plan: SelectionPlan,
    ffmpeg: ResolvedFfmpeg,
    info: VideoInfo,
    options: DownloadOptions,
  ): Promise<SelectionPlan> {
    const needsVideoEncoder = plan.kind === 'video' && plan.transcodeVideo;
    const needsAudioEncoder = plan.kind === 'audio' && plan.transcode;
    if (!needsVideoEncoder && !needsAudioEncoder) return plan;
    const { encoders } = await probeFfmpeg(ffmpeg.path);

    if (plan.kind === 'video') {
      const encoder = plan.container === 'webm' ? 'libvpx-vp9' : 'libx264';
      if (!encoders.has(encoder)) {
        throw new FfmpegNotFoundError(
          `This ffmpeg build has no ${encoder} encoder, required for transcoding.`,
          {
            hint: 'Drop --allow-transcode (the output will be mkv), or point STREAMFETCH_FFMPEG_PATH to a full ffmpeg build.',
          },
        );
      }
      return plan;
    }
    const format = plan.format as ConvertFormat;
    if (encoders.has(AUDIO_ENCODER[format])) return plan;
    const fallback = selectFormats(info.formats, { ...options, type: 'audio', audioFormat: 'm4a' });
    fallback.warnings.unshift(
      `This ffmpeg build cannot encode ${format} (${AUDIO_ENCODER[format]} missing); saving as m4a.`,
    );
    return fallback;
  }

  #outputPath(info: VideoInfo, plan: VideoPlan | AudioPlan, ext: string, options: DownloadOptions): string {
    const video = plan.kind === 'video' ? plan.video : undefined;
    const name = renderTemplate(
      options.filename ?? DEFAULT_FILENAME_TEMPLATE,
      {
        title: info.title,
        id: info.id,
        author: info.author,
        channel: info.author,
        extractor: info.extractor,
        height: video?.height !== undefined ? Math.min(video.height, video.width ?? video.height) : undefined,
        fps: video?.fps,
        quality:
          video?.qualityLabel ??
          (plan.kind === 'audio'
            ? `${Math.round((plan.audio.avgBitrate ?? plan.audio.bitrate) / 1000)}kbps`
            : undefined),
        itag: video?.id ?? plan.audio?.id,
        formatId: video?.id ?? plan.audio?.id,
        date: info.uploadDate?.slice(0, 10),
        container: ext,
      },
      ext,
    );
    return path.resolve(options.outputDir ?? process.cwd(), `${name}.${ext}`);
  }

  async #createTempDir(info: VideoInfo, discriminator: string): Promise<string> {
    const key = createHash('sha1').update(`${info.url}|${discriminator}`).digest('hex').slice(0, 10);
    // Pieces of a download can be hundreds of MB: not into a small RAM disk (see scratch.ts).
    const root = this.#options.tempDir ?? scratchRoot(1024 * 1024 * 1024).dir;
    const label = sanitizeFilename(info.id)
      .replace(/[^\w.-]/g, '_')
      .slice(0, 40);
    let dir = path.join(root, `streamfetch-dl-${label}-${key}`);
    // Two concurrent downloads of the same thing in this process must not share files.
    if (this.#activeTempDirs.has(dir)) dir = `${dir}-${process.pid}-${Date.now()}`;
    this.#activeTempDirs.add(dir);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  #mediaSource(info: VideoInfo, format: MediaFormat, signal?: AbortSignal): MediaSource {
    if (!format.url) throw new NetworkError(`Format ${format.id} has no direct URL`);
    const source: MediaSource = {
      url: format.url,
      headers: format.httpHeaders ?? {},
      rangeMode: 'header',
      refresh: async () => {
        this.#logger.debug(`refreshing format ${format.id}`);
        const fresh = await this.#extract(normalizeInput(info.url || info.id), signal, true);
        const match = fresh.info.formats.find(
          (f) =>
            f.id === format.id &&
            f.audioTrack?.id === format.audioTrack?.id &&
            Boolean(f.isDrc) === Boolean(format.isDrc) &&
            f.url,
        );
        if (!match?.url) throw new NetworkError(`Format ${format.id} is no longer offered for ${info.id}`);
        // Resuming mid-file is only safe when the bytes are the same encode.
        if (match.contentLength && format.contentLength && match.contentLength !== format.contentLength)
          throw new NetworkError(`Format ${format.id} changed on the site's side; retry the download`);
        return { url: match.url, headers: match.httpHeaders ?? {} };
      },
    };
    if (format.contentLength) source.contentLength = format.contentLength;
    return source;
  }

  async #downloadTracks(
    info: VideoInfo,
    extracted: ExtractedVideo,
    tracks: Track[],
    tempDir: string,
    engine: 'ytdlp' | 'direct',
    options: DownloadOptions,
    report: ProgressReporter,
  ): Promise<void> {
    // If one track fails, stop the other one instead of letting it run to completion.
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;

    const outcomes = await Promise.allSettled(
      tracks.map(async (track) => {
        try {
          if (engine === 'ytdlp')
            await this.#downloadTrackYtDlp(info, extracted, track, tempDir, options, report, signal);
          else await this.#downloadTrackDirect(info, track, options, report, signal);
        } catch (error) {
          controller.abort(error);
          throw error;
        }
      }),
    );
    const failures = outcomes
      .filter((o): o is PromiseRejectedResult => o.status === 'rejected')
      .map((o) => o.reason as unknown);
    if (failures.length) {
      throwIfAborted(options.signal);
      // Prefer the root cause over the sibling that was cancelled because of it.
      throw failures.find((e) => !isAbortLike(e)) ?? failures[0];
    }
  }

  async #downloadTrackDirect(
    info: VideoInfo,
    { format, stage, file }: Track,
    options: DownloadOptions,
    report: ProgressReporter,
    signal: AbortSignal,
  ): Promise<void> {
    const { fetch: fetchFn } = await this.#init();
    await downloadToFile({
      file,
      identity: `${info.id}:${format.id}:${format.audioTrack?.id ?? ''}:${format.contentLength ?? ''}`,
      source: this.#mediaSource(info, format, signal),
      chunkSize: options.chunkSize ?? DEFAULT_CHUNK_SIZE,
      retries: options.retries ?? DEFAULT_RETRIES,
      fetch: fetchFn,
      signal,
      onProgress: (bytes, total) => report(stage, bytes, total),
      onRetry: (r) => {
        this.#logger.debug(`${stage} retry ${r.attempt}: ${r.reason}`);
        this.emit('retry', { videoId: info.id, stage, ...r });
      },
    });
  }

  async #downloadTrackYtDlp(
    info: VideoInfo,
    extracted: ExtractedVideo,
    { format, stage, file }: Track,
    tempDir: string,
    options: DownloadOptions,
    report: ProgressReporter,
    signal: AbortSignal,
  ): Promise<void> {
    const binary = await this.#engineBinary(signal);
    const config = await this.#configFor(info.url);
    let current = extracted;
    let currentFormat = format;
    const infoFile = path.join(tempDir, `info-${path.basename(file)}.json`);
    for (let attempt = 0; ; attempt++) {
      if (!current.raw)
        throw new InvalidArgumentError('This extractor cannot be used with the yt-dlp engine.');
      await writeInfoFile(infoFile, singleFormatInfo(current.raw, currentFormat.id));
      const retries = options.retries ?? DEFAULT_RETRIES;
      const args = [
        '--load-info-json',
        infoFile,
        '-f',
        'all',
        '-o',
        templateEscape(file),
        '--no-playlist',
        '--retries',
        String(retries),
        '--fragment-retries',
        String(retries),
        ...(options.chunkSize ? ['--http-chunk-size', String(options.chunkSize)] : []),
        ...(options.ytdlpArgs ?? []),
      ];
      try {
        await runDownload({
          binary,
          config,
          args,
          signal,
          logger: this.#logger,
          onProgress: (p) => report(stage, p.bytes, p.total),
          onRetry: (reason) => {
            this.#logger.debug(`${stage} retry: ${reason}`);
            this.emit('retry', { videoId: info.id, stage, attempt: attempt + 1, reason, delayMs: 0 });
          },
        });
        if (!(await pathExists(file))) throw new YtDlpError(`yt-dlp did not produce ${path.basename(file)}.`);
        return;
      } catch (error) {
        if (!isStaleDownloadError(error) || attempt >= MAX_STREAM_REFRESHES) throw error;
        this.#logger.debug(`${stage}: stream URL went stale; extracting fresh ones`);
        current = await this.#extract(normalizeInput(info.url || info.id), signal, true);
        const match = current.info.formats.find(
          (f) => f.id === format.id && f.audioTrack?.id === format.audioTrack?.id,
        );
        if (!match) throw new NetworkError(`Format ${format.id} is no longer offered for ${info.id}`);
        if (match.contentLength && format.contentLength && match.contentLength !== format.contentLength) {
          // A different encode: resuming the old partial file would corrupt the output.
          await removeQuietly(`${file}.part`);
          await removeQuietly(file);
        }
        currentFormat = match;
      }
    }
  }

  async #fetchSubtitles(
    info: VideoInfo,
    extracted: ExtractedVideo,
    tempDir: string,
    options: DownloadOptions,
    warnings: string[],
  ): Promise<{ lang: string; file: string }[]> {
    const subs = options.subtitles;
    if (!subs || !extracted.raw) return [];
    try {
      const binary = await this.#engineBinary(options.signal);
      const config = await this.#configFor(info.url);
      const infoFile = await writeInfoFile(path.join(tempDir, 'info-subs.json'), extracted.raw);
      const dir = path.join(tempDir, 'subs');
      await mkdir(dir, { recursive: true });
      const found = await downloadSubtitles({
        binary,
        config,
        infoFile,
        dir,
        languages: subs.languages,
        auto: Boolean(subs.auto),
        signal: options.signal,
        logger: this.#logger,
      });
      if (found.length === 0) {
        const message = `No subtitles found for ${subs.languages.join(', ')}.`;
        warnings.push(message);
        this.emit('warning', { videoId: info.id, code: 'SUBTITLES', message });
      }
      return found;
    } catch (error) {
      throwIfAborted(options.signal);
      const message = `Could not fetch subtitles: ${(error as Error).message}`;
      warnings.push(message);
      this.emit('warning', { videoId: info.id, code: 'SUBTITLES', message });
      return [];
    }
  }

  async #runFfmpegStep(
    info: VideoInfo,
    plan: VideoPlan | AudioPlan,
    tracks: Track[],
    output: string,
    ext: string,
    range: ResolvedRange | undefined,
    tempDir: string,
    options: DownloadOptions,
    report: ProgressReporter,
    warnings: string[],
    subtitles: { lang: string; file: string }[],
  ): Promise<void> {
    const ffmpeg = await this.resolveFfmpeg();
    const embedMetadata = options.embedMetadata ?? true;
    const metadata: MetadataTags | undefined = embedMetadata ? this.#metadataTags(info, ext) : undefined;
    const chaptersFile =
      embedMetadata && info.chapters.length > 0 && !range ? path.join(tempDir, 'chapters.txt') : undefined;
    if (chaptersFile)
      await writeFile(
        chaptersFile,
        buildChaptersMetadata(info.chapters, info.durationSec, info.title),
        'utf8',
      );

    const wantsCover = options.embedThumbnail ?? plan.kind === 'audio';
    const coverSupported =
      plan.kind === 'video'
        ? plan.container === 'mp4' || plan.container === 'mkv'
        : COVER_AUDIO_FORMATS.has(ext as ConvertFormat);
    const cover =
      wantsCover && coverSupported
        ? await this.#prepareCover(info, ffmpeg, tempDir, options, warnings)
        : undefined;

    const outDuration = (range?.endSec ?? info.durationSec) - (range?.startSec ?? 0);
    let args: string[];
    let stage: Stage;
    if (plan.kind === 'video') {
      const [videoTrack, audioTrack] = tracks;
      stage = 'merge';
      args = buildMergeArgs({
        video: (videoTrack as Track).file,
        ...(audioTrack ? { audio: audioTrack.file } : {}),
        output,
        container: plan.container,
        transcodeVideo: plan.transcodeVideo,
        transcodeAudio: plan.transcodeAudio,
        videoCodec: formatVideoCodec(plan.video),
        ...(subtitles.length ? { subtitles } : {}),
        ...(range ? { range } : {}),
        ...(metadata ? { metadata } : {}),
        ...(chaptersFile ? { chaptersFile } : {}),
        ...(cover ? { cover } : {}),
      });
    } else {
      stage = 'convert';
      const audioPlan = plan as AudioPlan;
      const format: ConvertFormat = audioPlan.passthrough
        ? (ext as ConvertFormat)
        : (audioPlan.format as ConvertFormat);
      args = buildAudioArgs({
        input: (tracks[0] as Track).file,
        output,
        format,
        transcode: audioPlan.passthrough ? false : audioPlan.transcode,
        bitrate: options.audioBitrate ?? '192k',
        ...(range ? { range } : {}),
        ...(metadata ? { metadata } : {}),
        ...(chaptersFile ? { chaptersFile } : {}),
        ...(cover ? { cover } : {}),
      });
    }
    this.#logger.debug(`ffmpeg ${args.join(' ')}`);
    report(stage, 0, undefined, true);
    await runFfmpeg(ffmpeg.path, args, {
      durationSec: outDuration > 0 ? outDuration : info.durationSec,
      ...(options.signal ? { signal: options.signal } : {}),
      onProgress: (percent) => report(stage, percent, 100),
    });
    report(stage, 100, 100, true);
  }

  #metadataTags(info: VideoInfo, ext: string): MetadataTags {
    const tags: MetadataTags = { title: info.title, artist: info.author, comment: info.url };
    if (info.uploadDate) tags.date = info.uploadDate.slice(0, 10);
    // Long descriptions are fine in mp4/mkv/m4a atoms; ID3/Vorbis players show them poorly.
    if (info.description && (ext === 'mp4' || ext === 'mkv' || ext === 'm4a'))
      tags.description = info.description;
    if (ext === 'mp4' || ext === 'm4a') tags.purl = info.url;
    return tags;
  }

  /** Thumbnail failures produce warnings without failing the download. */
  async #prepareCover(
    info: VideoInfo,
    ffmpeg: ResolvedFfmpeg,
    tempDir: string,
    options: DownloadOptions,
    warnings: string[],
  ): Promise<string | undefined> {
    const thumbnail = info.thumbnails.find((t) => !/webp/i.test(t.url)) ?? info.thumbnails[0];
    if (!thumbnail) return undefined;
    const raw = path.join(tempDir, 'thumbnail.img');
    const cover = path.join(tempDir, 'cover.jpg');
    try {
      const { fetch: fetchFn } = await this.#init();
      const timeout = AbortSignal.timeout(THUMBNAIL_TIMEOUT_MS);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const response = await fetchFn(thumbnail.url, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await writeFile(raw, new Uint8Array(await response.arrayBuffer()));
      await runFfmpeg(
        ffmpeg.path,
        buildCoverArgs(raw, cover),
        options.signal ? { signal: options.signal } : {},
      );
      return cover;
    } catch (error) {
      throwIfAborted(options.signal);
      const message = `Could not embed thumbnail: ${(error as Error).message}`;
      warnings.push(message);
      this.emit('warning', { videoId: info.id, code: 'THUMBNAIL', message });
      return undefined;
    }
  }

  #progressReporter(videoId: string, options: DownloadOptions): ProgressReporter {
    const meters = new Map<Stage, SpeedMeter>();
    const throttles = new Map<Stage, (force?: boolean) => boolean>();
    return (stage, bytes, total, force = false) => {
      let meter = meters.get(stage);
      if (!meter) meters.set(stage, (meter = new SpeedMeter()));
      let throttle = throttles.get(stage);
      if (!throttle) throttles.set(stage, (throttle = createThrottle(PROGRESS_INTERVAL_MS)));
      const isTransfer = stage === 'video' || stage === 'audio';
      if (isTransfer) meter.record(bytes);
      const complete = total !== undefined && bytes >= total;
      if (!throttle(force || complete)) return;
      const event: ProgressEvent = {
        videoId,
        stage,
        bytes,
        percent: total ? Math.min(100, (bytes / total) * 100) : 0,
      };
      if (total !== undefined) event.total = total;
      if (isTransfer) {
        const speed = meter.speed;
        if (speed !== undefined) event.speedBps = speed;
        const eta = meter.eta(total, bytes);
        if (eta !== undefined) event.etaSec = eta;
      }
      this.emit('progress', event);
      try {
        options.onProgress?.(event);
      } catch (error) {
        this.#logger.warn(`onProgress callback threw: ${(error as Error).message}`);
      }
    };
  }

  #result(
    info: VideoInfo,
    plan: VideoPlan | AudioPlan,
    outputPath: string,
    ext: string,
    size: number,
    started: number,
    warnings: string[],
    skipped: boolean,
  ): DownloadResult {
    const result: DownloadResult = {
      path: outputPath,
      sizeBytes: size,
      container: ext,
      info,
      durationMs: Date.now() - started,
      warnings,
    };
    if (skipped) result.skipped = true;
    if (plan.kind === 'video') {
      result.video = plan.video;
      if (plan.audio) result.audio = plan.audio;
    } else {
      result.audio = plan.audio;
    }
    return result;
  }
}

type ProgressReporter = (stage: Stage, bytes: number, total: number | undefined, force?: boolean) => void;

/** A temp-file name that carries the source container, so yt-dlp and ffmpeg agree on the extension. */
function trackName(kind: 'video' | 'audio', format: MediaFormat): string {
  const ext = format.container.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  return `${kind}.${ext}`;
}
