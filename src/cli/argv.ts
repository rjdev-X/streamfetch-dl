import type { CAC } from 'cac';

/**
 * Two things the command-line parser (cac/mri) gets wrong for a downloader:
 *
 * 1. A value that starts with a dash is taken for the next option, so `--ytdlp-arg --sponsorblock-remove` and
 *    `--loop -1` fail with "Unknown option".
 * 2. A value that looks like a number is turned into a number, so `--password 0099` reaches yt-dlp as `99` and
 *    `-n 007` names the file `7.mp4`.
 *
 * `normalizeArgv` runs before parsing and glues such values to their option (`--opt=value`);
 * `restoreStringOptions` runs after parsing and puts the original text back for options that are text by nature.
 */

interface ValueOption {
  /** Every spelling, as typed: `-n`, `--filename`. */
  flags: string[];
  /** The camelCase name cac stores the value under. */
  name: string;
}

/** Options whose value is always text, even when it looks like a number. */
const TEXT_OPTIONS = new Set([
  'password',
  'videoPassword',
  'username',
  'twofactor',
  'filename',
  'poToken',
  'visitorData',
  'cookies',
  'cookiesFromBrowser',
  'proxy',
  'location',
  'impersonate',
  'client',
  'extractorArgs',
  'ytdlpArg',
  'ytdlpPath',
  'gallerydlPath',
  'ytdlpChannel',
  'formatSelector',
  'formatIds',
  'formatIdVideo',
  'formatIdAudio',
  'itagVideo',
  'itagAudio',
  'subs',
  'lang',
  'output',
]);

/** Options that take the next word as their value even when it starts with `--`. */
const ALWAYS_TAKE_NEXT = new Set(['--ytdlp-arg']);

function camel(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

function valueOptions(cli: CAC): ValueOption[] {
  const out: ValueOption[] = [];
  const commands = [cli.globalCommand, ...cli.commands];
  for (const command of commands) {
    for (const option of command.options) {
      if (!option.rawName.includes('<')) continue;
      const flags = option.rawName.match(/(?<![\w-])--?[a-zA-Z][\w-]*/g) ?? [];
      const long = flags.find((f) => f.startsWith('--'));
      if (!long) continue;
      out.push({ flags, name: camel(long.slice(2)) });
    }
  }
  return out;
}

function knownFlags(cli: CAC): Set<string> {
  const flags = new Set<string>(['--help', '-h', '--version', '-v', '--']);
  for (const command of [cli.globalCommand, ...cli.commands]) {
    for (const option of command.options) {
      for (const flag of option.rawName.match(/(?<![\w-])--?[a-zA-Z][\w-]*/g) ?? []) {
        flags.add(flag);
        if (flag.startsWith('--no-')) flags.add(`--${flag.slice(5)}`);
      }
    }
  }
  return flags;
}

/** Glue values that start with a dash (`--loop -1`, `--ytdlp-arg --restrict-filenames`) to their option. */
export function normalizeArgv(argv: string[], cli: CAC): string[] {
  const takes = new Map<string, ValueOption>();
  for (const option of valueOptions(cli)) for (const flag of option.flags) takes.set(flag, option);
  const known = knownFlags(cli);
  const out = argv.slice(0, 2);
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i] as string;
    if (token === '--') {
      out.push(...rest.slice(i));
      break;
    }
    const next = rest[i + 1];
    if (
      token.startsWith('--') &&
      !token.includes('=') &&
      takes.has(token) &&
      next !== undefined &&
      next.startsWith('-') &&
      next !== '--' &&
      next.length > 1 &&
      (ALWAYS_TAKE_NEXT.has(token) || /^-\d/.test(next) || !known.has(next.split('=')[0] as string))
    ) {
      out.push(`${token}=${next}`);
      i++;
      continue;
    }
    out.push(token);
  }
  return out;
}

/** Put back the original text of text-like options that the parser turned into numbers. */
export function restoreStringOptions(options: Record<string, unknown>, argv: string[], cli: CAC): void {
  const specs = valueOptions(cli).filter((option) => TEXT_OPTIONS.has(option.name));
  const rest = argv.slice(2);
  const end = rest.indexOf('--');
  const tokens = end === -1 ? rest : rest.slice(0, end);
  for (const spec of specs) {
    const raw: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i] as string;
      for (const flag of spec.flags) {
        if (token === flag) {
          const value = tokens[i + 1];
          if (value !== undefined) raw.push(value);
        } else if (flag.startsWith('--') && token.startsWith(`${flag}=`)) {
          raw.push(token.slice(flag.length + 1));
        }
      }
    }
    if (raw.length === 0 || !(spec.name in options)) continue;
    options[spec.name] = raw.length > 1 ? raw : raw[0];
  }
}
