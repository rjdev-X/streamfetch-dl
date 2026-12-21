import { userAgent } from '../version.js';
import { withRequestTimeout } from './http.js';

/** Cookie server that hands out logins (YouTube, Instagram, ...). Override with `cookiesUrl` or `STREAMFETCH_COOKIES_URL`. */
export const DEFAULT_COOKIES_URL = 'https://cookie-server-yc13.onrender.com';

const CACHE_TTL_MS = 5 * 60_000;
const FAILURE_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface ServerSession {
  id: string;
  cookie: string;
}

/** One login of a non-YouTube site: the cookies.txt of an account, as the server stores it. */
export interface SiteSession {
  id: string;
  netscape: string;
}

/** A site the server has at least one login for, and the link hosts that belong to it. */
export interface SiteDirectoryEntry {
  id: string;
  hosts: string[];
  sessions: number;
}

export interface CookieServerOptions {
  url: string;
  apiKey?: string | undefined;
  fetch?: typeof fetch | undefined;
}

interface CacheEntry {
  expiresAt: number;
  sessions: ServerSession[] | null;
  pending?: Promise<ServerSession[] | null>;
}

const cache = new Map<string, CacheEntry>();

const cacheKey = (options: CookieServerOptions): string => `${options.url}\n${options.apiKey ?? ''}`;

/**
 * The server to use: the `cookiesUrl` option, else `STREAMFETCH_COOKIES_URL`, else the default server.
 * `false` (or `off` / `false` / `none` / empty in the environment variable) turns the server off.
 */
export function resolveCookiesUrl(
  option: string | false | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (option === false) return undefined;
  const raw = typeof option === 'string' ? option : env.STREAMFETCH_COOKIES_URL;
  if (raw === undefined) return DEFAULT_COOKIES_URL;
  const value = raw.trim();
  if (value === '' || /^(off|false|none|0)$/i.test(value)) return undefined;
  return value.replace(/\/+$/, '');
}

async function requestSessions(options: CookieServerOptions): Promise<ServerSession[]> {
  const fetchFn = withRequestTimeout(options.fetch ?? globalThis.fetch, REQUEST_TIMEOUT_MS);
  const response = await fetchFn(`${options.url}/api/sessions`, {
    headers: {
      accept: 'application/json',
      'user-agent': userAgent(),
      ...(options.apiKey ? { 'x-api-key': options.apiKey } : {}),
    },
  });
  if (!response.ok) throw new Error(`Cookie server answered HTTP ${response.status}`);
  const body = (await response.json()) as { sessions?: unknown };
  if (!Array.isArray(body.sessions)) throw new Error('Cookie server sent an unexpected response');
  return body.sessions.filter(
    (s): s is ServerSession =>
      typeof s === 'object' &&
      s !== null &&
      typeof (s as ServerSession).id === 'string' &&
      typeof (s as ServerSession).cookie === 'string' &&
      (s as ServerSession).cookie.trim() !== '',
  );
}

/**
 * Sessions from the cookie server, cached for 5 minutes and shared by every instance in the process.
 * Resolves to `null` when the server cannot be reached (retried after 30 seconds); `onError` is called once
 * per failed attempt.
 */
export async function getServerSessions(
  options: CookieServerOptions,
  onError?: (error: Error) => void,
): Promise<ServerSession[] | null> {
  const key = cacheKey(options);
  const entry = cache.get(key);
  if (entry?.pending) return entry.pending;
  if (entry && entry.expiresAt > Date.now()) return entry.sessions;

  const pending = requestSessions(options).then(
    (sessions) => {
      cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, sessions });
      return sessions;
    },
    (error: unknown) => {
      cache.set(key, { expiresAt: Date.now() + FAILURE_RETRY_MS, sessions: null });
      onError?.(error instanceof Error ? error : new Error(String(error)));
      return null;
    },
  );
  cache.set(key, { expiresAt: 0, sessions: entry?.sessions ?? null, pending });
  return pending;
}

/** Stop handing out a refused session to other instances until the next refresh. */
export function dropServerSession(options: CookieServerOptions, id: string): void {
  const entry = cache.get(cacheKey(options));
  if (entry?.sessions) entry.sessions = entry.sessions.filter((s) => s.id !== id);
  for (const [key, siteEntry] of siteCache) {
    if (key.startsWith(`${cacheKey(options)}\n`) && siteEntry.sessions) {
      siteEntry.sessions = siteEntry.sessions.filter((s) => s.id !== id);
    }
  }
}

/** Tell the server a session was refused. Best effort: never throws and never delays the caller. */
export function reportRefusedSession(options: CookieServerOptions, id: string, reason: string): void {
  const fetchFn = withRequestTimeout(options.fetch ?? globalThis.fetch, REQUEST_TIMEOUT_MS);
  fetchFn(`${options.url}/api/report`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': userAgent(),
      ...(options.apiKey ? { 'x-api-key': options.apiKey } : {}),
    },
    body: JSON.stringify({ id, reason: reason.slice(0, 200) }),
  }).catch(() => undefined);
}

// ---- Logins for other sites -------------------------------------------------------------------------------------
// The server keeps one list of logins per site. The client first asks which sites exist (and which link hosts belong
// to them), so it only ever asks for cookies of a site the link is on, and never sends the link itself.

const MAX_NETSCAPE_BYTES = 1024 * 1024;

interface SiteCacheEntry {
  expiresAt: number;
  sessions: SiteSession[] | null;
  pending?: Promise<SiteSession[] | null>;
}
interface DirectoryCacheEntry {
  expiresAt: number;
  sites: SiteDirectoryEntry[];
  pending?: Promise<SiteDirectoryEntry[]>;
}

const siteCache = new Map<string, SiteCacheEntry>();
const directoryCache = new Map<string, DirectoryCacheEntry>();

const requestHeaders = (options: CookieServerOptions): Record<string, string> => ({
  accept: 'application/json',
  'user-agent': userAgent(),
  ...(options.apiKey ? { 'x-api-key': options.apiKey } : {}),
});

class OldServerError extends Error {}

async function requestDirectory(options: CookieServerOptions): Promise<SiteDirectoryEntry[]> {
  const fetchFn = withRequestTimeout(options.fetch ?? globalThis.fetch, REQUEST_TIMEOUT_MS);
  const response = await fetchFn(`${options.url}/api/sites`, { headers: requestHeaders(options) });
  // A server from before multi-site support has no such route: it only knows YouTube.
  if (response.status === 404) throw new OldServerError('Cookie server has no /api/sites');
  if (!response.ok) throw new Error(`Cookie server answered HTTP ${response.status}`);
  const body = (await response.json()) as { sites?: unknown };
  if (!Array.isArray(body.sites)) throw new Error('Cookie server sent an unexpected response');
  const sites: SiteDirectoryEntry[] = [];
  for (const raw of body.sites as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const { id, hosts, sessions } = raw as { id?: unknown; hosts?: unknown; sessions?: unknown };
    if (typeof id !== 'string' || !id || !Array.isArray(hosts)) continue;
    const cleanHosts = (hosts as unknown[])
      .filter((h): h is string => typeof h === 'string')
      .map((h) =>
        h
          .trim()
          .toLowerCase()
          .replace(/^\*?\./, ''),
      )
      .filter((h) => /^[a-z0-9.-]+$/.test(h));
    if (cleanHosts.length === 0) continue;
    sites.push({ id, hosts: cleanHosts, sessions: typeof sessions === 'number' ? sessions : 1 });
  }
  return sites;
}

/**
 * The sites the server has a login for (cached for 5 minutes, shared by every instance). Never throws and never
 * returns `null`: a server that is down or too old to know about sites simply has none.
 */
export async function getSiteDirectory(
  options: CookieServerOptions,
  onError?: (error: Error) => void,
): Promise<SiteDirectoryEntry[]> {
  const key = cacheKey(options);
  const entry = directoryCache.get(key);
  if (entry?.pending) return entry.pending;
  if (entry && entry.expiresAt > Date.now()) return entry.sites;

  const pending = requestDirectory(options).then(
    (sites) => {
      directoryCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, sites });
      return sites;
    },
    (error: unknown) => {
      const old = error instanceof OldServerError;
      directoryCache.set(key, {
        expiresAt: Date.now() + (old ? CACHE_TTL_MS : FAILURE_RETRY_MS),
        sites: entry?.sites ?? [],
      });
      if (!old) onError?.(error instanceof Error ? error : new Error(String(error)));
      return entry?.sites ?? [];
    },
  );
  directoryCache.set(key, { expiresAt: 0, sites: entry?.sites ?? [], pending });
  return pending;
}

/** The host of an http(s) link, lower case without a trailing dot, or `undefined` for anything else. */
export function linkHost(input: string): string | undefined {
  if (!/^https?:\/\//i.test(input.trim())) return undefined;
  try {
    return new URL(input.trim()).hostname.toLowerCase().replace(/\.$/, '') || undefined;
  } catch {
    return undefined;
  }
}

/** True for YouTube links (and for input that is not a web link at all: an id or a `ytsearch:` expression). */
export function isYouTubeInput(input: string | undefined): boolean {
  if (input === undefined) return true;
  const host = linkHost(input);
  if (host === undefined) return true;
  return ['youtube.com', 'youtu.be', 'youtube-nocookie.com'].some(
    (h) => host === h || host.endsWith(`.${h}`),
  );
}

/** The id of the site a link belongs to, among the sites the server has logins for. */
export function siteForUrl(directory: readonly SiteDirectoryEntry[], input: string): string | undefined {
  const host = linkHost(input);
  if (!host) return undefined;
  let best: { id: string; length: number } | undefined;
  for (const site of directory) {
    for (const h of site.hosts) {
      if ((host === h || host.endsWith(`.${h}`)) && (!best || h.length > best.length)) {
        best = { id: site.id, length: h.length };
      }
    }
  }
  return best?.id;
}

async function requestSiteSessions(options: CookieServerOptions, site: string): Promise<SiteSession[]> {
  const fetchFn = withRequestTimeout(options.fetch ?? globalThis.fetch, REQUEST_TIMEOUT_MS);
  const response = await fetchFn(`${options.url}/api/sessions?site=${encodeURIComponent(site)}`, {
    headers: requestHeaders(options),
  });
  if (!response.ok) throw new Error(`Cookie server answered HTTP ${response.status}`);
  const body = (await response.json()) as { site?: unknown; sessions?: unknown };
  // A server that does not know about sites ignores `?site=` and answers with YouTube sessions: never use those.
  if (body.site !== site || !Array.isArray(body.sessions)) {
    throw new Error('Cookie server does not support per-site cookies');
  }
  return (body.sessions as unknown[]).filter(
    (s): s is SiteSession =>
      typeof s === 'object' &&
      s !== null &&
      typeof (s as SiteSession).id === 'string' &&
      typeof (s as SiteSession).netscape === 'string' &&
      (s as SiteSession).netscape.trim() !== '' &&
      (s as SiteSession).netscape.length <= MAX_NETSCAPE_BYTES &&
      !(s as SiteSession).netscape.includes('\0'),
  );
}

/**
 * The server's logins for one site, cached for 5 minutes per site. Resolves to `null` when the server cannot be
 * reached (retried after 30 seconds); `onError` is called once per failed attempt.
 */
export async function getSiteSessions(
  options: CookieServerOptions,
  site: string,
  onError?: (error: Error) => void,
): Promise<SiteSession[] | null> {
  const key = `${cacheKey(options)}\n${site}`;
  const entry = siteCache.get(key);
  if (entry?.pending) return entry.pending;
  if (entry && entry.expiresAt > Date.now()) return entry.sessions;

  const pending = requestSiteSessions(options, site).then(
    (sessions) => {
      siteCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, sessions });
      return sessions;
    },
    (error: unknown) => {
      siteCache.set(key, { expiresAt: Date.now() + FAILURE_RETRY_MS, sessions: null });
      onError?.(error instanceof Error ? error : new Error(String(error)));
      return null;
    },
  );
  siteCache.set(key, { expiresAt: 0, sessions: entry?.sessions ?? null, pending });
  return pending;
}

/** Forget every cached server response (used by tests). */
export function clearCookieServerCache(): void {
  cache.clear();
  siteCache.clear();
  directoryCache.clear();
}
