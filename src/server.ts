/**
 * A ready-made HTTP API around streamfetch-dl, for websites, bots and apps.
 *
 *   import { createHandler } from 'streamfetch-dl/server';
 *   app.use('/api/media', createHandler());          // Express
 *   export default createHandler();                  // Vercel / Next.js API route
 *   createServer({ port: 3000 });                    // standalone
 */
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { StreamFetch } from './StreamFetch.js';
import { isStreamFetchError } from './errors.js';
import { isPrivateHost } from './utils/private-host.js';
import { makeScratchDir } from './ytdlp/scratch.js';
import type { AudioFormat, StreamFetchOptions } from './types.js';

export interface HandlerOptions {
  /** Your own instance (shared across requests). Otherwise one is created on first use from `options`. */
  client?: StreamFetch;
  options?: StreamFetchOptions;
  /** Require this key (header `x-api-key` or `?key=`). Several keys may be given. */
  apiKey?: string | string[];
  /** Only accept links on these sites, e.g. `['youtube.com', 'youtu.be']` (subdomains included). Strongly recommended for public servers. */
  allowedHosts?: string[];
  /**
   * Let callers point the server at private, loopback and link-local addresses (a home server, a lab network, tests).
   * Off by default: on a public server it would let anyone reach your internal network through it.
   */
  allowPrivateHosts?: boolean;
  /** Downloads/streams running at once; more get HTTP 429. Default 2. */
  maxConcurrent?: number;
  /** Allow cross-origin browser calls: `true` for any site, or one origin. Default off. */
  cors?: boolean | string;
  /** Which actions to serve. Default: all. */
  actions?: ApiAction[];
  /** Called with unexpected (non-library) errors. Default: print them to stderr. */
  onError?: (error: unknown) => void;
}

export type ApiAction =
  'info' | 'links' | 'formats' | 'raw' | 'extract' | 'search' | 'images' | 'stream' | 'sites';

const ALL_ACTIONS: ApiAction[] = [
  'info',
  'links',
  'formats',
  'raw',
  'extract',
  'search',
  'images',
  'stream',
  'sites',
];
const AUDIO_FORMATS = new Set(['original', 'mp3', 'm4a', 'aac', 'opus', 'ogg', 'flac', 'wav']);
const QUALITY = /^(best|worst|\d{3,4}p(\d{2,3})?)$/;
const ITEMS = /^[\d:,\-\s]+$/;

const STATUS: Record<string, number> = {
  INVALID_URL: 400,
  INVALID_ARGUMENT: 400,
  UNSUPPORTED_URL: 400,
  VIDEO_UNAVAILABLE: 404,
  PRIVATE_VIDEO: 403,
  AGE_RESTRICTED: 403,
  MEMBERS_ONLY: 403,
  AUTH_REQUIRED: 403,
  DRM_PROTECTED: 403,
  REGION_BLOCKED: 451,
  LIVE_STREAM: 422,
  NO_SUITABLE_FORMAT: 422,
  RATE_LIMITED: 429,
  BOT_CHECK: 503,
  ENGINE_START_FAILED: 503,
  FILE_EXISTS: 409,
  NETWORK: 502,
  EXTRACTOR: 502,
};

const MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mka: 'audio/x-matroska',
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = 'BAD_REQUEST',
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

const HELP = {
  success: true,
  usage: '?action=<action>&url=<link>',
  actions: {
    info: 'title, thumbnail and the available qualities (photo posts: kind "picture" with the pictures; playlists: kind "playlist" with its items)',
    links: 'direct links, best first (optional &manifests=1)',
    formats: 'every format with all details',
    raw: 'the complete raw data from yt-dlp',
    extract: 'structure of a playlist/channel/album (&depth=0-3, &items=1:10)',
    search: '&q=words (&site=youtube, &limit=10)',
    images: 'list pictures of a gallery page (&limit=20, &range=1-10)',
    stream: 'download: &type=video&quality=1080p  or  &type=audio&format=mp3',
    sites: 'every supported site (&filter=word)',
  },
};

function checkUrl(value: string | null, allowed: string[] | undefined, allowPrivate = false): string {
  if (!value) throw new HttpError(400, 'url is required');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new HttpError(400, 'url must be a valid http(s) link', 'INVALID_URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new HttpError(400, 'url must be a valid http(s) link', 'INVALID_URL');
  if (!allowPrivate && isPrivateHost(parsed.hostname))
    throw new HttpError(400, 'Links to private or local addresses are not allowed', 'INVALID_URL');
  if (allowed?.length) {
    const host = parsed.hostname.toLowerCase();
    if (!allowed.some((a) => host === a.toLowerCase() || host.endsWith(`.${a.toLowerCase()}`))) {
      throw new HttpError(403, 'This site is not allowed on this server', 'HOST_NOT_ALLOWED');
    }
  }
  return value;
}

function intParam(params: URLSearchParams, name: string, min: number, max: number, fallback: number): number {
  const raw = params.get(name);
  if (raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new HttpError(400, `${name} must be a whole number from ${min} to ${max}`, 'INVALID_ARGUMENT');
  return value;
}

const safeName = (title: string): string =>
  title
    .replace(/[^\p{L}\p{N}._ -]+/gu, '')
    .trim()
    .slice(0, 100) || 'download';

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  if (res.headersSent) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(JSON.stringify(body));
}

/** A request handler for Node's `http`, Express, Next.js/Vercel API routes and similar. */
export function createHandler(
  config: HandlerOptions = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const actions = new Set(config.actions ?? ALL_ACTIONS);
  const keys = [config.apiKey ?? []].flat().filter(Boolean);
  const maxConcurrent = config.maxConcurrent ?? 2;
  let active = 0;
  let shared: Promise<StreamFetch> | undefined;
  const client = (): Promise<StreamFetch> => {
    if (config.client) return Promise.resolve(config.client);
    shared ??= StreamFetch.create(config.options).catch((error: unknown) => {
      shared = undefined;
      throw error;
    });
    return shared;
  };
  const cors = (res: ServerResponse): void => {
    if (!config.cors) return;
    res.setHeader('access-control-allow-origin', config.cors === true ? '*' : config.cors);
    res.setHeader('access-control-allow-headers', 'x-api-key, content-type');
    res.setHeader('access-control-allow-methods', 'GET, OPTIONS');
  };

  return async (req, res) => {
    cors(res);
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD')
        throw new HttpError(405, 'Use GET', 'METHOD_NOT_ALLOWED', { allow: 'GET, HEAD, OPTIONS' });
      const params = new URL(req.url ?? '/', 'http://localhost').searchParams;
      if (keys.length) {
        const header = req.headers['x-api-key'];
        const given = (Array.isArray(header) ? header[0] : header) ?? params.get('key') ?? '';
        if (!keys.includes(given)) throw new HttpError(401, 'Missing or invalid API key', 'UNAUTHORIZED');
      }
      const action = params.get('action') as ApiAction | null;
      if (!action)
        return send(res, 200, {
          ...HELP,
          actions: Object.fromEntries(
            Object.entries(HELP.actions).filter(([k]) => actions.has(k as ApiAction)),
          ),
        });
      if (!actions.has(action))
        throw new HttpError(400, `Unknown action. Use: ${[...actions].join(', ')}`, 'INVALID_ARGUMENT');
      const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000)]);
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const sig = AbortSignal.any([signal, abort.signal]);
      const yt = await client();

      switch (action) {
        case 'info': {
          const target = await yt.resolve(
            checkUrl(params.get('url'), config.allowedHosts, config.allowPrivateHosts),
            { signal: sig },
          );
          if (target.kind === 'playlist') {
            const list = target.playlist;
            return send(res, 200, {
              success: true,
              data: {
                kind: 'playlist',
                id: list.id,
                title: list.title,
                author: list.author,
                extractor: list.extractor,
                count: list.entries.length,
                hasPictures: list.hasPictures ?? false,
                entries: list.entries.slice(0, 100).map((e) => ({
                  id: e.id,
                  title: e.title,
                  url: e.url,
                  durationSec: e.durationSec,
                })),
                hint: 'This link holds several items. Use action=extract for the structure, action=images to save the pictures, or call action=info on one entry url.',
              },
            });
          }
          const info = target.info;
          return send(res, 200, {
            success: true,
            data: {
              // 'picture' = a photo post: no video or audio, use action=images (or the pictures listed here).
              kind: info.pictureOnly ? 'picture' : 'video',
              id: info.id,
              title: info.title,
              author: info.author,
              durationSec: info.durationSec,
              thumbnail: (info.pictureOnly ? info.thumbnails[0] : info.thumbnails.at(-1))?.url,
              isLive: info.isLive,
              extractor: info.extractor,
              qualities: info.qualities,
              audioQualities: info.audioQualities,
              ...(info.pictureOnly
                ? {
                    pictureOnly: true,
                    pictures: info.thumbnails.map(({ url, width, height }) => ({ url, width, height })),
                  }
                : {}),
            },
          });
        }
        case 'links':
          return send(res, 200, {
            success: true,
            data: await yt.getLinks(
              checkUrl(params.get('url'), config.allowedHosts, config.allowPrivateHosts),
              {
                manifests: params.get('manifests') === '1',
                signal: sig,
              },
            ),
          });
        case 'formats': {
          const info = await yt.getInfo(
            checkUrl(params.get('url'), config.allowedHosts, config.allowPrivateHosts),
            { signal: sig },
          );
          const data = JSON.parse(
            JSON.stringify(
              {
                id: info.id,
                title: info.title,
                thumbnails: info.thumbnails,
                subtitles: info.subtitles,
                chapters: info.chapters,
                formats: info.formats,
              },
              (k, v: unknown) => (/^(cookies?|authorization|set-cookie)$/i.test(k) ? undefined : v),
            ),
          );
          return send(res, 200, { success: true, data });
        }
        case 'raw': {
          const raw = await yt.getRawInfo(
            checkUrl(params.get('url'), config.allowedHosts, config.allowPrivateHosts),
            { signal: sig },
          );
          return send(res, 200, {
            success: true,
            data: JSON.parse(
              JSON.stringify(raw, (k, v: unknown) =>
                /^(cookies?|authorization|set-cookie)$/i.test(k) ? undefined : v,
              ),
            ),
          });
        }
        case 'extract': {
          const items = params.get('items') ?? undefined;
          if (items && !ITEMS.test(items)) throw new HttpError(400, 'invalid items', 'INVALID_ARGUMENT');
          const tree = await yt.extract(
            checkUrl(params.get('url'), config.allowedHosts, config.allowPrivateHosts),
            {
              depth: intParam(params, 'depth', 0, 3, 0),
              ...(items ? { items } : {}),
              signal: sig,
            },
          );
          return send(res, 200, { success: true, data: tree });
        }
        case 'search': {
          const q = params.get('q')?.trim();
          if (!q || q.length > 200)
            throw new HttpError(400, 'q is required (up to 200 characters)', 'INVALID_ARGUMENT');
          const site = params.get('site') ?? undefined;
          if (site && !/^[a-z0-9_]+$/i.test(site))
            throw new HttpError(400, 'invalid site', 'INVALID_ARGUMENT');
          const result = await yt.search(q, {
            limit: intParam(params, 'limit', 1, 50, 10),
            ...(site ? { site } : {}),
            signal: sig,
          });
          return send(res, 200, { success: true, data: result });
        }
        case 'images': {
          const range = params.get('range') ?? undefined;
          if (range && !/^[\d,:\-\s]+$/.test(range))
            throw new HttpError(400, 'invalid range', 'INVALID_ARGUMENT');
          const list = await yt.images(
            checkUrl(params.get('url'), config.allowedHosts, config.allowPrivateHosts),
            {
              limit: intParam(params, 'limit', 1, 500, 50),
              ...(range ? { range } : {}),
              signal: sig,
            },
          );
          return send(res, 200, {
            success: true,
            data: { ...list, items: list.items.map(({ raw: _raw, ...item }) => item) },
          });
        }
        case 'sites': {
          const filter = params.get('filter')?.toLowerCase();
          const all = await yt.sites({ signal: sig });
          return send(res, 200, {
            success: true,
            data: filter ? all.filter((s) => s.toLowerCase().includes(filter)) : all,
          });
        }
        case 'stream': {
          const url = checkUrl(params.get('url'), config.allowedHosts, config.allowPrivateHosts);
          const wanted = params.get('type') ?? 'video';
          if (wanted !== 'audio' && wanted !== 'video')
            throw new HttpError(400, 'invalid type', 'INVALID_ARGUMENT');
          const type = wanted;
          const quality = params.get('quality') ?? '1080p';
          const format = params.get('format') ?? (type === 'audio' ? 'mp3' : 'original');
          if (!QUALITY.test(quality)) throw new HttpError(400, 'invalid quality', 'INVALID_ARGUMENT');
          if (!AUDIO_FORMATS.has(format)) throw new HttpError(400, 'invalid format', 'INVALID_ARGUMENT');
          if (active >= maxConcurrent)
            return send(
              res,
              429,
              { success: false, code: 'BUSY', error: 'Server is busy, try again shortly' },
              { 'retry-after': '10' },
            );
          active++;
          let cleanup = async (): Promise<void> => undefined;
          try {
            const info = await yt.getInfo(url, { signal: sig });
            const name = safeName(info.title);
            let stream: Readable;
            let filename: string;
            let size: number | undefined;
            if (type === 'audio' && format === 'original') {
              const s = await yt.stream(info, { type: 'audio', signal: sig });
              stream = s;
              filename = `${name}.${s.format.container}`;
              size = s.format.contentLength || undefined;
            } else {
              const dir = await makeScratchDir('streamfetch-');
              cleanup = () => rm(dir, { recursive: true, force: true });
              const result =
                type === 'audio'
                  ? await yt.download(info, {
                      type: 'audio',
                      audioFormat: format as AudioFormat,
                      outputDir: dir,
                      signal: sig,
                    })
                  : await yt.download(info, {
                      type: 'video',
                      quality,
                      container: 'mp4',
                      outputDir: dir,
                      signal: sig,
                    });
              stream = createReadStream(result.path);
              filename = `${name}${path.extname(result.path)}`;
              size = result.sizeBytes;
            }
            res.writeHead(200, {
              'content-type':
                MIME[path.extname(filename).slice(1).toLowerCase()] ?? 'application/octet-stream',
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
              ...(size ? { 'content-length': String(size) } : {}),
              'cache-control': 'no-store',
            });
            await new Promise<void>((resolve) => {
              const finish = () => resolve();
              res.once('close', finish);
              stream.once('error', () => {
                res.destroy();
                finish();
              });
              stream.pipe(res);
            });
          } finally {
            active--;
            await cleanup();
          }
          return;
        }
      }
    } catch (error) {
      if (res.writableEnded) return;
      if (error instanceof HttpError)
        return send(
          res,
          error.status,
          { success: false, code: error.code, error: error.message },
          error.headers,
        );
      if (isStreamFetchError(error)) {
        return send(res, STATUS[error.code] ?? 500, {
          success: false,
          code: error.code,
          error: error.message,
          ...(error.hint ? { hint: error.hint } : {}),
        });
      }
      if (config.onError) config.onError(error);
      else
        process.stderr.write(
          `[streamfetch-dl/server] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
        );
      if (res.headersSent) return void res.destroy();
      return send(res, 500, { success: false, code: 'INTERNAL', error: 'Internal server error' });
    }
  };
}

/** Start a standalone server. Returns the Node `http.Server` (call `.close()` to stop). */
export function createServer(config: HandlerOptions & { port?: number; host?: string } = {}): http.Server {
  const { port = 3000, host = '0.0.0.0', ...handlerOptions } = config;
  const server = http.createServer(createHandler(handlerOptions));
  server.listen(port, host);
  return server;
}
