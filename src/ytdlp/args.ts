import path from 'node:path';
import type { ExtractorArgs } from '../types.js';

/** Everything that shapes how every yt-dlp process is started. */
export interface EngineConfig {
  cookieFile?: string | undefined;
  cookiesFromBrowser?: string | undefined;
  /** Private config file holding credentials. */
  secretConfig?: string | undefined;
  netrc?: boolean | undefined;
  proxy?: string | undefined;
  cacheDir?: string | false | undefined;
  ffmpegLocation?: string | undefined;
  poToken?: string | undefined;
  visitorData?: string | undefined;
  clients?: string[] | undefined;
  extractorArgs?: ExtractorArgs | undefined;
  lang?: string | undefined;
  location?: string | undefined;
  impersonate?: string | undefined;
  jsRuntime?: string | undefined;
  remoteComponents?: string[] | undefined;
  useYtdlpConfig?: boolean | undefined;
  concurrentFragments?: number | undefined;
  rateLimit?: string | undefined;
  sleepRequestsSec?: number | undefined;
  extraArgs?: string[] | undefined;
}

/** The runtime streamfetch-dl itself runs on, in yt-dlp's `--js-runtimes` syntax. */
export function defaultJsRuntime(): string {
  const versions = process.versions as Record<string, string | undefined>;
  const name = versions.bun ? 'bun' : versions.deno ? 'deno' : 'node';
  return `${name}:${process.execPath}`;
}

/** Normalise a PO token: `CLIENT.CONTEXT+TOKEN` is used as given, a bare token targets the web client. */
export function normalizePoToken(token: string): string {
  const value = token.trim();
  return value.includes('+') ? value : `web.gvs+${value}`;
}

function formatValue(value: string | number | boolean | readonly string[]): string {
  if (Array.isArray(value)) return value.join(',');
  return String(value);
}

export function buildExtractorArgs(config: EngineConfig): string[] {
  const merged = new Map<string, Map<string, string>>();
  const set = (ie: string, key: string, value: string) => {
    const keys = merged.get(ie) ?? new Map<string, string>();
    keys.set(key, value);
    merged.set(ie, keys);
  };
  for (const [ie, keys] of Object.entries(config.extractorArgs ?? {})) {
    for (const [key, value] of Object.entries(keys)) set(ie, key, formatValue(value));
  }
  if (config.clients?.length) set('youtube', 'player_client', config.clients.join(','));
  if (config.poToken) set('youtube', 'po_token', normalizePoToken(config.poToken));
  if (config.visitorData) set('youtube', 'visitor_data', config.visitorData);
  if (config.lang) set('youtube', 'lang', config.lang);

  const args: string[] = [];
  for (const [ie, keys] of merged) {
    args.push('--extractor-args', `${ie}:${[...keys].map(([k, v]) => `${k}=${v}`).join(';')}`);
  }
  return args;
}

/** Arguments shared by every yt-dlp invocation. Order matters: config handling comes first. */
export function buildBaseArgs(config: EngineConfig): string[] {
  const args: string[] = [];
  if (!config.useYtdlpConfig) args.push('--ignore-config');
  if (config.secretConfig) args.push('--config-locations', config.secretConfig);
  args.push('--no-update', '--no-colors', '--no-mtime', '--socket-timeout', '30');

  if (config.cacheDir === false) args.push('--no-cache-dir');
  else if (config.cacheDir) args.push('--cache-dir', path.join(config.cacheDir, 'yt-dlp'));

  if (config.cookieFile) args.push('--cookies', config.cookieFile);
  if (config.cookiesFromBrowser) args.push('--cookies-from-browser', config.cookiesFromBrowser);
  if (config.netrc) args.push('--netrc');
  if (config.proxy) args.push('--proxy', config.proxy);
  if (config.ffmpegLocation) args.push('--ffmpeg-location', config.ffmpegLocation);
  if (config.impersonate !== undefined) args.push('--impersonate', config.impersonate);
  if (config.location) args.push('--xff', config.location);
  if (config.jsRuntime) args.push('--js-runtimes', config.jsRuntime);
  for (const component of config.remoteComponents ?? []) args.push('--remote-components', component);
  if (config.concurrentFragments) args.push('--concurrent-fragments', String(config.concurrentFragments));
  if (config.rateLimit) args.push('--limit-rate', config.rateLimit);
  if (config.sleepRequestsSec && config.sleepRequestsSec > 0)
    args.push('--sleep-requests', String(config.sleepRequestsSec));
  args.push(...buildExtractorArgs(config));
  args.push(...(config.extraArgs ?? []));
  return args;
}
