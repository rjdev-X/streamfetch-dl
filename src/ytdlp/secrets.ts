import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Quote one config-file value the way yt-dlp's (shlex-style) parser expects. */
export function configQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

/**
 * Private temp files (cookies, credentials). Credentials never reach argv, where any local user could
 * read them from the process list. Files are 0600 in a 0700 directory and removed on close and on exit.
 */
export class SecretFiles {
  readonly #root: string | undefined;
  readonly #base: string;
  #dir: Promise<string> | undefined;
  #dirPath: string | undefined;
  readonly #onExit = () => {
    if (this.#dirPath) {
      try {
        rmSync(this.#dirPath, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    }
  };

  constructor(tempDir?: string) {
    this.#root = tempDir;
    this.#base = tempDir ?? os.tmpdir();
  }

  async #ensureDir(): Promise<string> {
    this.#dir ??= (async () => {
      const dir = path.join(this.#base, `streamfetch-dl-secret-${randomBytes(6).toString('hex')}`);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700).catch(() => undefined);
      this.#dirPath = dir;
      process.once('exit', this.#onExit);
      return dir;
    })();
    return this.#dir;
  }

  async write(name: string, content: string): Promise<string> {
    const file = path.join(await this.#ensureDir(), name);
    await writeFile(file, content, { mode: 0o600 });
    await chmod(file, 0o600).catch(() => undefined);
    return file;
  }

  get root(): string | undefined {
    return this.#root;
  }

  async close(): Promise<void> {
    process.off('exit', this.#onExit);
    const dir = this.#dirPath;
    this.#dir = undefined;
    this.#dirPath = undefined;
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
