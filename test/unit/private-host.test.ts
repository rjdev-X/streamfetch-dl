import { describe, expect, it } from 'vitest';
import { isPrivateHost } from '../../src/utils/private-host.js';

describe('isPrivateHost', () => {
  it.each([
    'localhost',
    'localhost.',
    'foo.localhost',
    'metadata',
    'db.internal',
    'printer.local',
    '127.0.0.1',
    '127.1.2.3',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '[::1]',
    '[::]',
    '[fe80::1]',
    '[fd00::1]',
    '[fc00::1]',
    '[::ffff:127.0.0.1]',
    '[::ffff:7f00:1]',
    '[::ffff:10.0.0.1]',
    '[::ffff:169.254.169.254]',
    '[::ffff:192.168.0.1]',
    '[::127.0.0.1]',
    '[64:ff9b::7f00:1]',
    '[::ffff:0:127.0.0.1]',
    '[2002:7f00:1::]',
    '[ff02::1]',
  ])('refuses %s', (host) => {
    expect(isPrivateHost(host)).toBe(true);
  });

  it.each([
    'example.com',
    'www.youtube.com',
    'sub.domain.co.uk',
    '8.8.8.8',
    '172.32.0.1',
    '172.15.0.1',
    '1.1.1.1',
    '[2606:4700:4700::1111]',
    '[2001:db8::1]',
    '[::ffff:8.8.8.8]',
    '[64:ff9b::808:808]',
  ])('allows %s', (host) => {
    expect(isPrivateHost(host)).toBe(false);
  });

  it('agrees with what URL gives for the disguised forms', () => {
    for (const url of [
      'http://[::ffff:127.0.0.1]/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://127.1/',
      'http://0177.0.0.1/',
      'http://localhost./',
    ]) {
      expect(isPrivateHost(new URL(url).hostname), url).toBe(true);
    }
  });
});
