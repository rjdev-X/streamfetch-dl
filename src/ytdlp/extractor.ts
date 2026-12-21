import type {
  ExtractedTarget,
  ExtractedVideo,
  Extractor,
  GetPlaylistOptions,
  GetVideoOptions,
  ResolveOptions,
  SearchOptions,
} from '../extractor/Extractor.js';
import { InvalidArgumentError, RateLimitedError, YtDlpError } from '../errors.js';
import type { Logger, PlaylistInfo } from '../types.js';
import type { RequestGovernor } from '../utils/governor.js';
import { buildBaseArgs, type EngineConfig } from './args.js';
import { classifyFailure, warningLines } from './failures.js';
import { isPlaylistInfo, normalizePlaylist, normalizeVideo, type RawInfo } from './normalize.js';
import type { ResolvedYtDlp } from './resolve.js';
import { runYtDlp } from './run.js';

/** What the extractor needs from its owner; resolved lazily so construction never touches disk or network. */
export interface EngineHandle {
  binary(signal?: AbortSignal): Promise<ResolvedYtDlp>;
  /** The engine settings; `url` is the link about to be worked on (a site may have its own login cookies). */
  config(url?: string): Promise<EngineConfig>;
  readonly governor: RequestGovernor;
  readonly logger: Logger;
}

const SEARCH_PREFIX: Record<string, string> = {
  youtube: 'ytsearch',
  yt: 'ytsearch',
  youtubedate: 'ytsearchdate',
  soundcloud: 'scsearch',
  sc: 'scsearch',
  niconico: 'nicosearch',
  google: 'gvsearch',
  yahoo: 'yvsearch',
  bilibili: 'bilisearch',
  bandcamp: 'bcsearch',
};

export function searchExpression(query: string, site = 'youtube', limit = 10): string {
  const key = site.trim().toLowerCase();
  const prefix = SEARCH_PREFIX[key] ?? (/^[a-z]+search[a-z]*$/.test(key) ? key : undefined);
  if (!prefix) {
    throw new InvalidArgumentError(`Unknown search site "${site}".`, {
      hint: `Use one of ${Object.keys(SEARCH_PREFIX).join(', ')} or a yt-dlp search prefix like ytsearchdate.`,
    });
  }
  const count = Math.max(1, Math.min(100, Math.floor(limit)));
  return `${prefix}${count}:${query}`;
}

export class YtDlpExtractor implements Extractor {
  readonly name = 'yt-dlp';
  readonly #engine: EngineHandle;

  constructor(engine: EngineHandle) {
    this.#engine = engine;
  }

  async #json(args: string[], input: string, signal?: AbortSignal): Promise<RawInfo> {
    return (await this.#jsonWithWarnings(args, input, signal)).raw;
  }

  async #jsonWithWarnings(
    args: string[],
    input: string,
    signal?: AbortSignal,
  ): Promise<{ raw: RawInfo; warnings: string[] }> {
    const { governor, logger } = this.#engine;
    return governor.run(async () => {
      const [binary, config] = await Promise.all([this.#engine.binary(signal), this.#engine.config(input)]);
      const full = [...buildBaseArgs(config), '--ignore-no-formats-error', '-J', ...args, '--', input];
      logger.debug(`yt-dlp ${binary.version}: ${args.join(' ')} ${input}`);
      const result = await runYtDlp({
        binary: binary.path,
        args: full,
        signal,
        onStderrLine: (line) => logger.debug(`yt-dlp: ${line}`),
      });
      if (result.code !== 0) {
        const error = classifyFailure(result.stderr, 'extract', input);
        if (error instanceof RateLimitedError) governor.pause(30_000);
        throw error;
      }
      try {
        const parsed: unknown = JSON.parse(result.stdout);
        if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object');
        return { raw: parsed as RawInfo, warnings: warningLines(result.stderr) };
      } catch (cause) {
        throw new YtDlpError('yt-dlp returned output that is not valid JSON.', {
          cause,
          details: { stdout: result.stdout.slice(0, 500) },
        });
      }
    }, signal);
  }

  async getVideo(input: string, options: GetVideoOptions = {}): Promise<ExtractedVideo> {
    const { raw, warnings } = await this.#jsonWithWarnings(['--no-playlist'], input, options.signal);
    if (isPlaylistInfo(raw)) {
      throw new InvalidArgumentError(`This is a playlist or channel link, not a single video: ${input}`, {
        hint: 'Use getPlaylist()/downloadMany() (photo posts: downloadAny()/images()), or `streamfetch-dl <url>` on the command line. HTTP API: action=info shows what is inside, action=extract lists it, action=images saves pictures.',
      });
    }
    return { info: normalizeVideo(raw), raw, ...(warnings.length > 0 ? { warnings } : {}) };
  }

  async getPlaylist(input: string, options: GetPlaylistOptions = {}): Promise<PlaylistInfo> {
    const raw = await this.#json(
      ['--flat-playlist', '--yes-playlist', ...(options.items ? ['--playlist-items', options.items] : [])],
      input,
      options.signal,
    );
    if (!isPlaylistInfo(raw)) {
      throw new InvalidArgumentError(`This is a single video, not a playlist: ${input}`, {
        hint: 'Use getInfo()/download() for single videos.',
      });
    }
    return normalizePlaylist(raw);
  }

  async resolve(input: string, options: ResolveOptions = {}): Promise<ExtractedTarget> {
    const { raw, warnings } = await this.#jsonWithWarnings(
      [
        '--flat-playlist',
        options.playlist ? '--yes-playlist' : '--no-playlist',
        ...(options.items ? ['--playlist-items', options.items] : []),
      ],
      input,
      options.signal,
    );
    if (isPlaylistInfo(raw)) return { kind: 'playlist', playlist: normalizePlaylist(raw) };
    return {
      kind: 'video',
      video: { info: normalizeVideo(raw), raw, ...(warnings.length > 0 ? { warnings } : {}) },
    };
  }

  async getTree(input: string, options: GetPlaylistOptions = {}): Promise<RawInfo> {
    return this.#json(
      ['--flat-playlist', '--yes-playlist', ...(options.items ? ['--playlist-items', options.items] : [])],
      input,
      options.signal,
    );
  }

  async search(query: string, options: SearchOptions = {}): Promise<PlaylistInfo> {
    const expression = searchExpression(query, options.site, options.limit);
    const raw = await this.#json(['--flat-playlist', '--yes-playlist'], expression, options.signal);
    return normalizePlaylist(raw);
  }

  async listSites(signal?: AbortSignal): Promise<string[]> {
    const { governor } = this.#engine;
    return governor.run(async () => {
      const binary = await this.#engine.binary(signal);
      const result = await runYtDlp({
        binary: binary.path,
        args: ['--ignore-config', '--list-extractors'],
        signal,
      });
      if (result.code !== 0) throw classifyFailure(result.stderr, 'extract');
      return result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }, signal);
  }

  async describe(): Promise<Record<string, string>> {
    const binary = await this.#engine.binary();
    const config = await this.#engine.config();
    const details: Record<string, string> = {
      engine: `yt-dlp ${binary.version}`,
      'yt-dlp path': `${binary.path} (${binary.source})`,
      'js runtime': config.jsRuntime ?? 'yt-dlp default',
      cookies: config.cookieFile
        ? 'cookies.txt loaded'
        : config.cookiesFromBrowser
          ? `from browser (${config.cookiesFromBrowser})`
          : 'none (anonymous)',
    };
    if (config.proxy) details.proxy = 'configured';
    if (config.clients?.length) details['youtube clients'] = config.clients.join(', ');
    return details;
  }
}
