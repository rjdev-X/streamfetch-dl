import type { PlaylistInfo, ResolvedTarget, VideoInfo } from '../types.js';
import type { RawInfo } from '../ytdlp/normalize.js';

export interface ExtractedVideo {
  info: Omit<VideoInfo, 'qualities' | 'audioQualities'>;
  /**
   * yt-dlp's own info dict, exactly as `yt-dlp -J` printed it. Downloads hand it back to yt-dlp
   * (`--load-info-json`) so nothing is extracted twice. Absent for custom extractors.
   */
  raw?: RawInfo;
  /** yt-dlp's `WARNING:` lines from this extraction: they say why a video came back without formats. */
  warnings?: string[];
}

export interface GetVideoOptions {
  signal?: AbortSignal | undefined;
}

export interface GetPlaylistOptions {
  signal?: AbortSignal | undefined;
  /** yt-dlp `--playlist-items` spec, e.g. `1:10,15`. */
  items?: string | undefined;
}

export interface ResolveOptions extends GetPlaylistOptions {
  /** Treat a video link that also carries a playlist as the playlist. Default: just the video. */
  playlist?: boolean | undefined;
}

/** What `Extractor.resolve` finds behind a link, before it is normalised into `ResolvedTarget`. */
export type ExtractedTarget =
  { kind: 'video'; video: ExtractedVideo } | { kind: 'playlist'; playlist: PlaylistInfo };

export interface SearchOptions {
  signal?: AbortSignal | undefined;
  limit?: number | undefined;
  /** `youtube` (default), `soundcloud`, ... or a raw yt-dlp prefix such as `ytsearchdate`. */
  site?: string | undefined;
}

/** Engines (yt-dlp by default) return the same normalized media types. */
export interface Extractor {
  readonly name: string;
  /** Extract one video from any URL the engine supports. */
  getVideo(input: string, options?: GetVideoOptions): Promise<ExtractedVideo>;
  getPlaylist(input: string, options?: GetPlaylistOptions): Promise<PlaylistInfo>;
  /** Optional single-request "video or playlist?" lookup; without it StreamFetch guesses from the URL. */
  resolve?(input: string, options?: ResolveOptions): Promise<ExtractedTarget>;
  search?(query: string, options?: SearchOptions): Promise<PlaylistInfo>;
  /** The engine's own structure of a link (channels, tabs, albums, seasons), not flattened. */
  getTree?(input: string, options?: GetPlaylistOptions): Promise<Record<string, unknown>>;
  /** Names of every supported site (`yt-dlp --list-extractors`). */
  listSites?(signal?: AbortSignal): Promise<string[]>;
  /** Versions and settings for `streamfetch-dl doctor`. */
  describe(): Promise<Record<string, string>>;
}

export type { ResolvedTarget };
