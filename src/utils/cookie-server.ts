import { userAgent } from '../version.js';
import { withRequestTimeout } from './http.js';

/** Cookie server that hands out YouTube sessions. Override with `cookiesUrl` or `STREAMFETCH_COOKIES_URL`. */
export const DEFAULT_COOKIES_URL = 'https://cookie-server-yc13.onrender.com';

const CACHE_TTL_MS = 5 * 60_000;
const FAILURE_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface ServerSession {
  id: string;
  cookie: string;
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

/** Forget every cached server response (used by tests). */
export function clearCookieServerCache(): void {
  cache.clear();
}
