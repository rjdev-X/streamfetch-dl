import path from 'node:path';
import { mkdir, readdir, stat } from 'node:fs/promises';
import {
  AuthRequiredError,
  GalleryDlError,
  GalleryDlNotFoundError,
  YtDlpNotFoundError,
  InvalidArgumentError,
  InvalidUrlError,
  UnsupportedUrlError,
  VideoUnavailableError,
} from '../errors.js';
import { runYtDlp, type RunYtDlpOptions, type RunYtDlpResult } from '../ytdlp/run.js';

/** Same process runner as yt-dlp, with gallery-dl error wording. */
async function run(options: RunYtDlpOptions): Promise<RunYtDlpResult> {
  try {
    return await runYtDlp(options);
  } catch (error) {
    if (error instanceof YtDlpNotFoundError) {
      throw new GalleryDlNotFoundError(error.message.replace(/yt-dlp/g, 'gallery-dl'), { cause: error });
    }
    throw error;
  }
}

/** Every file below `dir` changed since `since` (used when gallery-dl's own output cannot be parsed). */
async function filesChangedSince(dir: string, since: number): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string, depth: number): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory() && depth < 4) await walk(full, depth + 1);
      else if (entry.isFile() && !entry.name.endsWith('.part') && (await stat(full)).mtimeMs >= since)
        found.push(full);
    }
  };
  await walk(dir, 0);
  return found.sort();
}

/** One downloadable picture, video or file found on a gallery page (Instagram post, Reddit gallery, Pinterest board, ...). */
export interface ImageItem {
  url: string;
  /** Position in the gallery, starting at 1. */
  index: number;
  filename: string;
  extension: string;
  width?: number;
  height?: number;
  /** Site name as gallery-dl knows it (`instagram`, `reddit`, `pinterest`, ...). */
  category: string;
  subcategory: string;
  title?: string;
  author?: string;
  id?: string | number;
  /** Everything gallery-dl reported about this file. */
  raw: Record<string, unknown>;
}

export interface ImageList {
  items: ImageItem[];
  /** Links the gallery points to (albums, user pages) that gallery-dl would visit next. */
  queued: string[];
  category?: string;
  subcategory?: string;
}

export interface GalleryRunOptions {
  binary: string;
  /** Netscape cookies.txt, for sites that need a login. */
  cookiesFile?: string | undefined;
  /** Read the login from an installed browser instead, e.g. `firefox` or `chrome:Profile 1`. */
  cookiesFromBrowser?: string | undefined;
  proxy?: string | undefined;
  /** gallery-dl range, e.g. `1-10`, `5`, `3-` or `1,4,9-12`. */
  range?: string | undefined;
  /** Only take the first N files (same as `range: '1-N'`). */
  limit?: number | undefined;
  /** Sleep between requests, in seconds (be polite to small sites). */
  sleep?: number | undefined;
  /** Extra gallery-dl arguments. Advanced: only pass values you trust. */
  extraArgs?: string[] | undefined;
  signal?: AbortSignal | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export interface GalleryDownloadOptions extends GalleryRunOptions {
  outputDir: string;
  /** gallery-dl filename format, e.g. `{id}_{num}.{extension}`. Default: the site's own naming. */
  filename?: string | undefined;
  /** Download again even if the file already exists. */
  overwrite?: boolean | undefined;
  onFile?: ((file: string, index: number) => void) | undefined;
}

export interface GalleryDownloadResult {
  /** Files written now. */
  files: string[];
  /** Files that were already there. */
  skipped: string[];
  dir: string;
}

function assertUrl(input: string): string {
  const value = input.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new InvalidUrlError(input);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new InvalidUrlError(input);
  return value;
}

function rangeArgs(options: GalleryRunOptions): string[] {
  let range = options.range?.trim();
  if (range !== undefined && !/^[\d,:\-\s]+$/.test(range)) {
    throw new InvalidArgumentError(
      `Invalid range "${options.range}". Use forms like 1-10, 5, 3- or 1,4,9-12.`,
    );
  }
  if (!range && options.limit !== undefined) {
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new InvalidArgumentError('limit must be a whole number of 1 or more.');
    }
    range = `1-${options.limit}`;
  }
  return range ? ['--range', range] : [];
}

function browserArgs(options: GalleryRunOptions): string[] {
  const browser = options.cookiesFromBrowser?.trim();
  if (!browser) return [];
  if (browser.startsWith('-')) {
    throw new InvalidArgumentError(
      `Invalid browser "${options.cookiesFromBrowser}". Use forms like firefox or chrome:Profile 1.`,
    );
  }
  return ['--cookies-from-browser', browser];
}

function commonArgs(options: GalleryRunOptions): string[] {
  return [
    ...(options.cookiesFile ? ['--cookies', options.cookiesFile] : []),
    ...browserArgs(options),
    ...(options.proxy ? ['--proxy', options.proxy] : []),
    ...(options.sleep && options.sleep > 0 ? ['--sleep-request', String(options.sleep)] : []),
    ...rangeArgs(options),
    ...(options.extraArgs ?? []),
  ];
}

const LOGIN_HINT =
  'This site only shows these pictures to a signed-in account. Export your cookies while you are signed in ' +
  '(a Netscape cookies.txt, for example with the "Get cookies.txt LOCALLY" browser extension) and run again with ' +
  '--cookies cookies.txt, or use --cookies-from-browser firefox. Library: cookiesFile / cookiesFromBrowser. ' +
  'Use a spare account: sites sometimes lock accounts that download a lot.';

/** `https://www.instagram.com/p/x` -> `instagram.com`. */
function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return 'This site';
  }
}

/** gallery-dl exit codes are a bit mask: 4 HTTP, 8 not found, 16 login, 64 no extractor. */
export function galleryFailure(url: string, code: number | null, stderr: string): Error {
  const last = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
  const mask = code ?? 1;
  if (mask & 64) return new UnsupportedUrlError(url);
  const wantsLogin =
    mask & 16 ||
    /\b401\b|unauthori[sz]ed|log(?:ged)?[ -]?in\b|sign(?:ed)?[ -]?in\b|checkpoint|challenge_required|authentication/i.test(
      last,
    );
  if (wantsLogin) {
    return new AuthRequiredError(`${siteOf(url)} wants you to be signed in. ${last}`.trim(), {
      hint: LOGIN_HINT,
    });
  }
  if (mask & 8) return new VideoUnavailableError(last || 'Nothing was found at this link.');
  if (/\b403\b|forbidden/i.test(last)) {
    return new GalleryDlError(`${siteOf(url)} refused the request. ${last}`.trim(), {
      hint:
        'A 403 means the site turned the request away. Signing in (--cookies cookies.txt), a proxy (--proxy) or a ' +
        'pause between requests (--sleep 2) usually helps.',
    });
  }
  return new GalleryDlError(last || `gallery-dl exited with code ${mask}`);
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : typeof value === 'number' ? String(value) : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

function authorOf(meta: Record<string, unknown>): string | undefined {
  for (const key of ['author', 'user', 'uploader', 'owner', 'artist', 'creator']) {
    const value = meta[key];
    if (typeof value === 'string' && value) return value;
    if (value && typeof value === 'object') {
      const nested = value as Record<string, unknown>;
      const name = text(nested['name']) ?? text(nested['username']) ?? text(nested['nick']);
      if (name) return name;
    }
  }
  return undefined;
}

/** Turn `gallery-dl --dump-json` output into a typed list. Message type 3 = file, 6 = queued link, 2 = folder. */
export function parseGalleryJson(output: string): ImageList {
  let messages: unknown;
  try {
    messages = JSON.parse(output.trim() || '[]');
  } catch (cause) {
    throw new GalleryDlError('gallery-dl returned output that is not JSON.', { cause });
  }
  const list: ImageList = { items: [], queued: [] };
  if (!Array.isArray(messages)) return list;
  for (const message of messages) {
    if (!Array.isArray(message)) continue;
    const [kind, first, second] = message as [number, unknown, unknown];
    if (kind === 2 && first && typeof first === 'object') {
      const meta = first as Record<string, unknown>;
      list.category ??= text(meta['category']);
      list.subcategory ??= text(meta['subcategory']);
    } else if (kind === 3 && typeof first === 'string') {
      const meta = (second && typeof second === 'object' ? second : {}) as Record<string, unknown>;
      const extension =
        text(meta['extension']) ?? /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(first)?.[1]?.toLowerCase() ?? '';
      const title = text(meta['title']) ?? text(meta['description']);
      const author = authorOf(meta);
      const id = typeof meta['id'] === 'number' ? meta['id'] : text(meta['id']);
      const width = num(meta['width']);
      const height = num(meta['height']);
      list.items.push({
        url: first,
        index: num(meta['num']) ?? list.items.length + 1,
        filename: text(meta['filename']) ?? `file-${list.items.length + 1}`,
        extension,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        category: text(meta['category']) ?? list.category ?? '',
        subcategory: text(meta['subcategory']) ?? list.subcategory ?? '',
        ...(title ? { title } : {}),
        ...(author ? { author } : {}),
        ...(id !== undefined ? { id } : {}),
        raw: meta,
      });
    } else if (kind === 6 && typeof first === 'string') {
      list.queued.push(first);
    }
  }
  return list;
}

/** List what is on a gallery page without downloading anything. */
export async function listGallery(url: string, options: GalleryRunOptions): Promise<ImageList> {
  const target = assertUrl(url);
  const result = await run({
    binary: options.binary,
    args: ['--dump-json', ...commonArgs(options), '--', target],
    signal: options.signal,
    env: options.env,
  });
  if (result.code !== 0 && !result.stdout.trim().startsWith('['))
    throw galleryFailure(target, result.code, result.stderr);
  return parseGalleryJson(result.stdout);
}

/** Download every file of a gallery into `outputDir`. gallery-dl prints one path per file (`# ` = already there). */
export async function downloadGallery(
  url: string,
  options: GalleryDownloadOptions,
): Promise<GalleryDownloadResult> {
  const target = assertUrl(url);
  const dir = path.resolve(options.outputDir);
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  const skipped: string[] = [];
  const startedAt = Date.now() - 1000;
  const result = await run({
    binary: options.binary,
    args: [
      '--directory',
      dir,
      ...(options.filename ? ['--filename', options.filename] : []),
      ...(options.overwrite ? ['--no-skip'] : []),
      ...commonArgs(options),
      '--',
      target,
    ],
    signal: options.signal,
    env: options.env,
    onStdoutLine: (line) => {
      if (line.startsWith('# ')) {
        skipped.push(line.slice(2).trim());
      } else {
        const file = line.trim();
        files.push(file);
        options.onFile?.(file, files.length);
      }
    },
  });
  if (files.length === 0 && skipped.length === 0 && result.code === 0) {
    // The output format differs between versions: fall back to looking at what appeared in the folder.
    files.push(...(await filesChangedSince(dir, startedAt)));
  }
  if (result.code !== 0 && files.length === 0 && skipped.length === 0)
    throw galleryFailure(target, result.code, result.stderr);
  return { files, skipped, dir };
}
