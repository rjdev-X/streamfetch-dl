import { describe, expect, it } from 'vitest';
import { InvalidArgumentError, InvalidUrlError } from '../../src/errors.js';
import { normalizeInput } from '../../src/utils/url.js';
import { assertDownloadOptions } from '../../src/utils/validate.js';

describe('assertDownloadOptions', () => {
  it('accepts normal and empty options', () => {
    expect(() => assertDownloadOptions(undefined)).not.toThrow();
    expect(() => assertDownloadOptions({})).not.toThrow();
    expect(() =>
      assertDownloadOptions({
        type: 'audio',
        container: 'mkv',
        audioFormat: 'mp3',
        audioBitrate: '192k',
        outputDir: 'out',
        filename: '{title}',
        subtitles: { languages: ['en'], mode: 'both' },
      }),
    ).not.toThrow();
    expect(() => assertDownloadOptions({ audioBitrate: '320' })).not.toThrow();
  });

  it.each([
    [{ type: 'foo' }],
    [{ container: 'avi' }],
    [{ audioFormat: 'wma' }],
    [{ engine: 'bogus' }],
    [{ audioBitrate: 'nope' }],
    [{ filename: 5 }],
    [{ outputDir: 5 }],
    [{ subtitles: { languages: ['en'], mode: 'x' } }],
  ])('rejects %j with INVALID_ARGUMENT', (options) => {
    let error: unknown;
    try {
      assertDownloadOptions(options as never);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InvalidArgumentError);
    expect((error as InvalidArgumentError).code).toBe('INVALID_ARGUMENT');
  });
});

describe('normalizeInput', () => {
  it('rejects values that are not text', () => {
    for (const bad of [undefined, null, 42, {}]) {
      expect(() => normalizeInput(bad as never)).toThrow(InvalidUrlError);
    }
  });

  it('only accepts network links', () => {
    expect(normalizeInput('https://example.com/a.mp4')).toBe('https://example.com/a.mp4');
    expect(normalizeInput('rtmp://example.com/live/x')).toBe('rtmp://example.com/live/x');
    for (const bad of ['file:///etc/passwd', 'ftp://example.com/a.mp4', 'data://x', 'javascript://x']) {
      expect(() => normalizeInput(bad)).toThrow(InvalidUrlError);
    }
  });
});

describe('output folder and template extension', () => {
  it('fails early, in plain words, when the folder cannot be used', async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { ensureWritableDir } = await import('../../src/utils/fs.js');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sf-out-'));
    try {
      const file = path.join(dir, 'afile');
      await writeFile(file, 'x');
      await expect(ensureWritableDir(file)).rejects.toThrow(/is a file, not a folder/);
      await expect(ensureWritableDir(path.join(file, 'sub'))).rejects.toBeInstanceOf(InvalidArgumentError);
      await expect(ensureWritableDir(path.join(dir, 'new', 'deep'))).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not double the extension a template already ends with', async () => {
    const { renderTemplate } = await import('../../src/utils/filename.js');
    expect(renderTemplate('mine.mp4', {}, 'mp4')).toBe('mine');
    expect(renderTemplate('{title}.MP4', { title: 'Song' }, 'mp4')).toBe('Song');
    expect(renderTemplate('mine.mp3', {}, 'mp4')).toBe('mine.mp3');
    expect(renderTemplate('{title}', { title: 'Song' })).toBe('Song');
  });
});
