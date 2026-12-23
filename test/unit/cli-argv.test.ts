import { cac } from 'cac';
import { describe, expect, it } from 'vitest';
import { normalizeArgv, restoreStringOptions } from '../../src/cli/argv.js';

function build() {
  const cli = cac('sf');
  cli
    .command('[...urls]', 'download')
    .option('-n, --filename <template>', 'name')
    .option('--password <password>', 'password')
    .option('--video-password <password>', 'video password')
    .option('--username <user>', 'user')
    .option('--ytdlp-arg <arg>', 'raw arg')
    .option('--concurrency <n>', 'parallel')
    .option('--native', 'native')
    .option('--verbose', 'verbose');
  cli.command('gif <input>', 'gif').option('--loop <n>', 'loop count').option('--width <px>', 'width');
  return cli;
}

function parse(args: string[]) {
  const cli = build();
  const argv = normalizeArgv(['node', 'sf', ...args], cli);
  cli.parse(argv, { run: false });
  restoreStringOptions(cli.options, argv, cli);
  return cli;
}

describe('command-line values', () => {
  it('keeps numeric-looking passwords, usernames and names as typed', () => {
    const cli = parse([
      'u',
      '--password',
      '0099',
      '--video-password=0123',
      '--username',
      '12345',
      '-n',
      '007',
    ]);
    expect(cli.options.password).toBe('0099');
    expect(cli.options.videoPassword).toBe('0123');
    expect(cli.options.username).toBe('12345');
    expect(cli.options.filename).toBe('007');
    expect(cli.args).toEqual(['u']);
  });

  it('still turns real numbers into numbers', () => {
    const cli = parse(['u', '--concurrency', '3']);
    expect(cli.options.concurrency).toBe(3);
  });

  it('takes a value that starts with two dashes for --ytdlp-arg, repeatable', () => {
    const cli = parse(['u', '--native', '--ytdlp-arg', '--sponsorblock-remove', '--ytdlp-arg', 'sponsor']);
    expect(cli.options.ytdlpArg).toEqual(['--sponsorblock-remove', 'sponsor']);
    expect(cli.options.native).toBe(true);
  });

  it('takes a negative number as the value of an option', () => {
    const cli = parse(['gif', 'in.mp4', '--loop', '-1']);
    expect(cli.options.loop).toBe(-1);
  });

  it('does not swallow a real flag that follows an option', () => {
    const argv = normalizeArgv(['node', 'sf', 'u', '--concurrency', '--verbose'], build());
    expect(argv.slice(2)).toEqual(['u', '--concurrency', '--verbose']);
  });

  it('leaves everything after -- alone', () => {
    const argv = normalizeArgv(['node', 'sf', 'u', '--', '--password', '-1'], build());
    expect(argv.slice(2)).toEqual(['u', '--', '--password', '-1']);
  });
});
