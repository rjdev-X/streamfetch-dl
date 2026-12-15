import pc from 'picocolors';
import { StreamFetch } from '../StreamFetch.js';
import { InvalidArgumentError } from '../errors.js';
import { formatDuration } from '../utils/time.js';
import type { RawFlags } from './flags.js';
import { parseFlags } from './flags.js';
import { EXIT, createStderrLogger, exitCodeFor, plural, printError, table } from './output.js';

export interface SearchFlags extends RawFlags {
  site?: string;
  limit?: string | number;
}

export async function runSearch(queryWords: string[], flags: SearchFlags): Promise<number> {
  const query = queryWords.join(' ').trim();
  try {
    if (!query)
      throw new InvalidArgumentError('Missing search query.', {
        hint: 'Usage: streamfetch-dl search <words…> [-n 10] [--site youtube]',
      });
    const { instance } = parseFlags(flags);
    const yt = await StreamFetch.create({ ...instance, logger: createStderrLogger(Boolean(flags.verbose)) });
    try {
      const limit = flags.limit === undefined ? 10 : Number(flags.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new InvalidArgumentError('--limit must be a whole number from 1 to 100.');
      const results = await yt.search(query, { limit, ...(flags.site ? { site: flags.site } : {}) });
      if (flags.json) {
        process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
        return EXIT.OK;
      }
      if (results.entries.length === 0) {
        process.stderr.write('No results.\n');
        return EXIT.OK;
      }
      process.stdout.write(
        `${table(
          results.entries.map((e, i) => [
            pc.dim(String(i + 1).padStart(3)),
            e.durationSec ? formatDuration(e.durationSec) : '',
            e.title,
            pc.dim(e.url),
          ]),
        )}\n`,
      );
      return EXIT.OK;
    } finally {
      await yt.close();
    }
  } catch (error) {
    printError(error, Boolean(flags.verbose));
    return exitCodeFor(error);
  }
}

export async function runSites(filter: string | undefined, flags: RawFlags): Promise<number> {
  try {
    const { instance } = parseFlags(flags);
    instance.cookies = false;
    const yt = await StreamFetch.create({ ...instance, logger: createStderrLogger(Boolean(flags.verbose)) });
    try {
      const all = await yt.sites();
      const needle = filter?.toLowerCase();
      const names = needle ? all.filter((n) => n.toLowerCase().includes(needle)) : all;
      if (flags.json) process.stdout.write(`${JSON.stringify(names, null, 2)}\n`);
      else {
        process.stdout.write(`${names.join('\n')}\n`);
        process.stderr.write(
          `${pc.dim(`${plural(names.length, 'extractor')}${needle ? ` matching "${filter}"` : ''}`)}\n`,
        );
      }
      return EXIT.OK;
    } finally {
      await yt.close();
    }
  } catch (error) {
    printError(error, Boolean(flags.verbose));
    return exitCodeFor(error);
  }
}

export interface EngineFlags extends RawFlags {
  gallery?: boolean;
  update?: boolean;
  force?: boolean;
  rollback?: boolean;
}

export async function runEngine(flags: EngineFlags): Promise<number> {
  try {
    const { instance } = parseFlags(flags);
    const logger = createStderrLogger(true);
    const yt = new StreamFetch({ ...instance, logger });
    try {
      if (flags.gallery) {
        if (flags.rollback) {
          const result = await yt.rollbackGalleryEngine();
          process.stdout.write(`Rolled back to gallery-dl ${result.version}\n`);
          return EXIT.OK;
        }
        if (flags.update || flags.force) {
          const result = await yt.updateGalleryEngine({ force: Boolean(flags.force) });
          process.stdout.write(
            result.updated
              ? `gallery-dl updated${result.previous ? ` ${result.previous} →` : ' to'} ${result.version}\n`
              : `gallery-dl ${result.version} is already the latest\n`,
          );
          return EXIT.OK;
        }
        const engine = await yt.getGalleryEngine();
        process.stdout.write(`gallery-dl ${engine.version}\n${engine.path} (${engine.source})\n`);
        return EXIT.OK;
      }
      if (flags.rollback) {
        const result = await yt.rollbackEngine();
        process.stdout.write(`Rolled back to yt-dlp ${result.version}\n`);
        return EXIT.OK;
      }
      if (flags.update || flags.force) {
        const result = await yt.updateEngine({ force: Boolean(flags.force) });
        process.stdout.write(
          result.updated
            ? `yt-dlp updated${result.previous ? ` ${result.previous} →` : ' to'} ${result.version}\n`
            : `yt-dlp ${result.version} is already the latest\n`,
        );
        return EXIT.OK;
      }
      const engine = await yt.getEngine();
      process.stdout.write(`yt-dlp ${engine.version}\n${engine.path} (${engine.source})\n`);
      return EXIT.OK;
    } finally {
      await yt.close();
    }
  } catch (error) {
    printError(error, Boolean(flags.verbose));
    return exitCodeFor(error);
  }
}
