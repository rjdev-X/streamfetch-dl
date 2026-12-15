import { InvalidArgumentError } from '../errors.js';
import { parseQuality } from '../selector/select.js';
import type {
  AudioFormat,
  Container,
  DownloadEngine,
  DownloadOptions,
  ExtractorArgs,
  QualitySelector,
  StreamFetchOptions,
} from '../types.js';
import { parseTime } from '../utils/time.js';

type Many = string | string[] | undefined;

/** Raw options as cac hands them over (camelCased; numbers may arrive as numbers, repeats as arrays). */
export interface RawFlags {
  quality?: string | number;
  audio?: boolean;
  image?: boolean;
  allFormats?: boolean;
  formatIds?: string;
  thumbnails?: boolean;
  allThumbnails?: boolean;
  format?: string;
  audioBitrate?: string | number;
  container?: string;
  output?: string;
  filename?: string;
  itagVideo?: string | number;
  itagAudio?: string | number;
  formatIdVideo?: string | number;
  formatIdAudio?: string | number;
  start?: string | number;
  end?: string | number;
  lang?: string;
  hdr?: boolean;
  strict?: boolean;
  allowTranscode?: boolean;
  list?: boolean;
  json?: boolean;
  raw?: boolean;
  playlist?: boolean;
  playlistItems?: string;
  concurrency?: string | number;
  cookies?: string;
  cookiesFromBrowser?: string;
  anonymous?: boolean;
  proxy?: string;
  poToken?: string;
  visitorData?: string;
  client?: string;
  username?: string;
  password?: string;
  twofactor?: string;
  videoPassword?: string;
  netrc?: boolean;
  impersonate?: string;
  extractorArgs?: Many;
  ytdlpArg?: Many;
  ytdlpPath?: string;
  gallerydlPath?: string;
  /** `--no-gallery` sets this to false: never fall back to gallery-dl for unsupported links. */
  gallery?: boolean;
  ytdlpChannel?: string;
  autoUpdate?: boolean;
  jsRuntime?: string;
  location?: string;
  rateLimit?: string;
  fragments?: string | number;
  engine?: string;
  native?: boolean;
  formatSelector?: string;
  live?: boolean;
  liveFromStart?: boolean;
  subs?: string;
  autoSubs?: boolean;
  subsMode?: string;
  overwrite?: boolean;
  skipExisting?: boolean;
  embed?: boolean;
  thumbnail?: boolean;
  yes?: boolean;
  verbose?: boolean;
}

export type CliAction = { kind: 'formats'; formats: 'all' | string[] } | { kind: 'thumbnails'; all: boolean };

export interface CliSettings {
  /** Alternative to a normal download: save every/selected format, or the thumbnails. */
  action?: CliAction;
  download: DownloadOptions;
  instance: StreamFetchOptions;
  list: boolean;
  json: boolean;
  raw: boolean;
  yes: boolean;
  verbose: boolean;
  playlist: boolean;
  playlistItems?: string;
  concurrency: number;
  /** Try gallery-dl for links yt-dlp does not support (default true). */
  gallery: boolean;
  /** True when the user gave any option that pins down what to download. */
  selectionGiven: boolean;
}

const CONTAINERS: readonly Container[] = ['mp4', 'mkv', 'webm'];
const AUDIO_FORMATS: readonly AudioFormat[] = ['mp3', 'm4a', 'aac', 'opus', 'ogg', 'flac', 'wav', 'original'];
const ENGINES: readonly DownloadEngine[] = ['auto', 'ytdlp', 'direct'];
const CHANNELS = ['stable', 'nightly', 'master'] as const;
const SUBS_MODES = ['file', 'embed', 'both'] as const;

function str(value: string | number | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim();
  return s === '' ? undefined : s;
}

function int(value: string | number | undefined, name: string): number | undefined {
  const s = str(value);
  if (s === undefined) return undefined;
  if (!/^\d+$/.test(s)) throw new InvalidArgumentError(`${name} must be a whole number, got "${s}".`);
  return Number(s);
}

function many(value: Many): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(String).filter((v) => v.trim() !== '');
}

/** `youtube:player_client=tv,web;lang=en` → `{ youtube: { player_client: 'tv,web', lang: 'en' } }`. */
export function parseExtractorArgs(values: string[]): ExtractorArgs {
  const out: ExtractorArgs = {};
  for (const value of values) {
    const colon = value.indexOf(':');
    if (colon <= 0) {
      throw new InvalidArgumentError(
        `--extractor-args must look like IE:key=value[;key=value], got "${value}".`,
      );
    }
    const ie = value.slice(0, colon).trim();
    const target = (out[ie] ??= {});
    for (const pair of value.slice(colon + 1).split(';')) {
      if (!pair.trim()) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) throw new InvalidArgumentError(`Bad extractor argument "${pair}" (expected key=value).`);
      target[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return out;
}

export function parseFlags(raw: RawFlags, env: NodeJS.ProcessEnv = process.env): CliSettings {
  const download: DownloadOptions = {};
  const instance: StreamFetchOptions = {};

  const quality = str(raw.quality);
  if (quality !== undefined) {
    parseQuality(quality);
    download.quality = quality as QualitySelector;
  }

  const format = str(raw.format)?.toLowerCase();
  if (format !== undefined) {
    if (!AUDIO_FORMATS.includes(format as AudioFormat)) {
      throw new InvalidArgumentError(`--format must be one of ${AUDIO_FORMATS.join(', ')}.`);
    }
    download.audioFormat = format as AudioFormat;
  }
  if (raw.audio || format !== undefined) download.type = 'audio';
  if (raw.image) {
    if (download.type === 'audio') throw new InvalidArgumentError('Use either --image or --audio, not both.');
    download.type = 'image';
  }
  let action: CliAction | undefined;
  const formatIds = str(raw.formatIds);
  if (raw.allFormats && formatIds !== undefined)
    throw new InvalidArgumentError('Use either --all-formats or --format-ids, not both.');
  if (raw.allFormats) action = { kind: 'formats', formats: 'all' };
  else if (formatIds !== undefined)
    action = {
      kind: 'formats',
      formats: formatIds
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    };
  if (raw.thumbnails || raw.allThumbnails) {
    if (action)
      throw new InvalidArgumentError('Thumbnails cannot be combined with --all-formats/--format-ids.');
    action = { kind: 'thumbnails', all: Boolean(raw.allThumbnails) };
  }

  const bitrate = str(raw.audioBitrate);
  if (bitrate !== undefined) {
    if (!/^\d{2,3}k?$/i.test(bitrate))
      throw new InvalidArgumentError('--audio-bitrate must look like 128k, 192k or 320k.');
    download.audioBitrate = /k$/i.test(bitrate) ? bitrate.toLowerCase() : `${bitrate}k`;
  }

  const container = str(raw.container)?.toLowerCase();
  if (container !== undefined) {
    if (!CONTAINERS.includes(container as Container)) {
      throw new InvalidArgumentError(`--container must be one of ${CONTAINERS.join(', ')}.`);
    }
    download.container = container as Container;
  }

  const output = str(raw.output);
  if (output !== undefined) download.outputDir = output;
  const filename = str(raw.filename);
  if (filename !== undefined) download.filename = filename;

  const videoId = str(raw.formatIdVideo) ?? str(raw.itagVideo);
  if (videoId !== undefined) download.videoFormatId = videoId;
  const audioId = str(raw.formatIdAudio) ?? str(raw.itagAudio);
  if (audioId !== undefined) download.audioFormatId = audioId;

  const start = str(raw.start);
  const end = str(raw.end);
  const startSec = start === undefined ? undefined : parseTime(start);
  const endSec = end === undefined ? undefined : parseTime(end);
  if (startSec !== undefined && endSec !== undefined && endSec <= startSec) {
    throw new InvalidArgumentError(`--end (${end}) must be after --start (${start}).`);
  }
  if (start !== undefined || end !== undefined) {
    download.range = {};
    if (start !== undefined) download.range.start = start;
    if (end !== undefined) download.range.end = end;
  }

  const lang = str(raw.lang);
  if (lang !== undefined) download.audioLanguage = lang;
  if (raw.hdr) download.hdr = true;
  if (raw.strict) download.strict = true;
  if (raw.allowTranscode) download.allowTranscode = true;
  if (raw.overwrite) download.overwrite = true;
  if (raw.skipExisting) download.skipExisting = true;
  if (raw.embed === false) {
    download.embedMetadata = false;
    download.embedThumbnail = false;
  }
  if (raw.thumbnail === false) download.embedThumbnail = false;

  const subs = str(raw.subs);
  if (subs !== undefined) {
    const mode = (str(raw.subsMode) ?? 'file').toLowerCase();
    if (!SUBS_MODES.includes(mode as (typeof SUBS_MODES)[number]))
      throw new InvalidArgumentError(`--subs-mode must be one of ${SUBS_MODES.join(', ')}.`);
    download.subtitles = {
      languages: subs
        .split(',')
        .map((l) => l.trim())
        .filter(Boolean),
      mode: mode as (typeof SUBS_MODES)[number],
      ...(raw.autoSubs ? { auto: true } : {}),
    };
  }

  if (raw.native) download.native = true;
  const selector = str(raw.formatSelector);
  if (selector !== undefined) download.formatSelector = selector;
  if (raw.live || raw.liveFromStart) download.live = raw.liveFromStart ? { fromStart: true } : true;
  const engine = str(raw.engine)?.toLowerCase();
  if (engine !== undefined) {
    if (!ENGINES.includes(engine as DownloadEngine))
      throw new InvalidArgumentError(`--engine must be one of ${ENGINES.join(', ')}.`);
    instance.engine = engine as DownloadEngine;
  }

  const concurrency = int(raw.concurrency, '--concurrency') ?? 2;
  if (concurrency < 1 || concurrency > 16)
    throw new InvalidArgumentError('--concurrency must be between 1 and 16.');

  const cookies = str(raw.cookies);
  if (raw.anonymous && (cookies !== undefined || raw.cookiesFromBrowser))
    throw new InvalidArgumentError('Use either --cookies/--cookies-from-browser or --anonymous, not both.');
  if (raw.anonymous) instance.cookies = false;
  else if (cookies !== undefined) instance.cookies = cookies;
  const fromBrowser = str(raw.cookiesFromBrowser);
  if (fromBrowser !== undefined) instance.cookiesFromBrowser = fromBrowser;

  const proxy = str(raw.proxy) ?? env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy;
  if (proxy) instance.proxy = proxy;
  const poToken = str(raw.poToken);
  if (poToken !== undefined) instance.poToken = poToken;
  const visitorData = str(raw.visitorData);
  if (visitorData !== undefined) instance.visitorData = visitorData;
  if (poToken !== undefined && visitorData === undefined) {
    throw new InvalidArgumentError('--po-token needs the --visitor-data it was minted for.');
  }
  const client = str(raw.client);
  if (client !== undefined)
    instance.clients = client
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);

  const username = str(raw.username);
  if (username !== undefined) instance.username = username;
  const password = str(raw.password) ?? env.STREAMFETCH_PASSWORD;
  if (password !== undefined) instance.password = password;
  const twoFactor = str(raw.twofactor);
  if (twoFactor !== undefined) instance.twoFactor = twoFactor;
  const videoPassword = str(raw.videoPassword);
  if (videoPassword !== undefined) instance.videoPassword = videoPassword;
  if (raw.netrc) instance.netrc = true;
  if (raw.impersonate !== undefined)
    instance.impersonate = String(raw.impersonate === 'true' ? '' : raw.impersonate);

  const extractorArgs = many(raw.extractorArgs);
  if (extractorArgs.length) instance.extractorArgs = parseExtractorArgs(extractorArgs);
  const extra = many(raw.ytdlpArg);
  if (extra.length) instance.ytdlpArgs = extra;
  const ytdlpPath = str(raw.ytdlpPath);
  if (ytdlpPath !== undefined) instance.ytdlpPath = ytdlpPath;
  const gallerydlPath = str(raw.gallerydlPath);
  if (gallerydlPath !== undefined) instance.gallerydlPath = gallerydlPath;
  const channel = str(raw.ytdlpChannel)?.toLowerCase();
  if (channel !== undefined) {
    if (!CHANNELS.includes(channel as (typeof CHANNELS)[number]))
      throw new InvalidArgumentError(`--ytdlp-channel must be one of ${CHANNELS.join(', ')}.`);
    instance.ytdlpChannel = channel as (typeof CHANNELS)[number];
  }
  if (raw.autoUpdate === false) instance.ytdlpAutoUpdate = false;
  const jsRuntime = str(raw.jsRuntime);
  if (jsRuntime !== undefined) instance.jsRuntime = jsRuntime;
  const location = str(raw.location);
  if (location !== undefined) instance.location = location;
  const rateLimit = str(raw.rateLimit);
  if (rateLimit !== undefined) instance.rateLimit = rateLimit;
  const fragments = int(raw.fragments, '--fragments');
  if (fragments !== undefined) {
    if (fragments < 1 || fragments > 32)
      throw new InvalidArgumentError('--fragments must be between 1 and 32.');
    instance.concurrentFragments = fragments;
  }

  const selectionGiven = [
    quality,
    format,
    container,
    output,
    filename,
    videoId,
    audioId,
    start,
    end,
    bitrate,
    selector,
    subs,
    raw.audio ? true : undefined,
    raw.image ? true : undefined,
    action ? true : undefined,
    raw.native ? true : undefined,
  ].some((v) => v !== undefined);

  const playlistItems = str(raw.playlistItems);
  return {
    ...(action ? { action } : {}),
    download,
    instance,
    list: Boolean(raw.list),
    json: Boolean(raw.json),
    raw: Boolean(raw.raw),
    yes: Boolean(raw.yes),
    verbose: Boolean(raw.verbose),
    playlist: Boolean(raw.playlist) || playlistItems !== undefined,
    ...(playlistItems !== undefined ? { playlistItems } : {}),
    concurrency,
    gallery: raw.gallery !== false,
    selectionGiven,
  };
}
