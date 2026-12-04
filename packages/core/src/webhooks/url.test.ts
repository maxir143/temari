import { describe, expect, it } from 'vitest';
import { checkWebhookUrl, isBlockedAddress } from './url.ts';

function rejection(url: string, allowPrivate = false): unknown {
  try {
    checkWebhookUrl(url, { allowPrivate });
  } catch (error) {
    return error;
  }
  throw new Error(`expected ${url} to be rejected`);
}

const blocked = [
  'http://127.1',
  'https://127.1',
  'http://2130706433',
  'http://0x7f000001',
  'https://0x7f000001',
  'https://2852039166',
  'https://127.0.0.1.',
  'http://[::ffff:127.0.0.1]',
  'https://[0:0:0:0:0:ffff:127.0.0.1]',
  'http://[::1]',
  'https://LOCALHOST',
  'https://user@example.com@127.0.0.1/',
  'ftp://example.com',
  'file:///etc/passwd',
  'javascript:alert(1)',
  'https://127.0.0.1/hook',
  'https://127.255.255.255/hook',
  'https://2130706433/hook', // decimal loopback, normalized by URL
  'https://0177.0.0.1/hook', // octal form
  'https://0x7f.1/hook', // hex form
  'https://10.1.2.3/hook',
  'https://172.16.0.1/hook',
  'https://172.31.255.255/hook',
  'https://192.168.1.1/hook',
  'https://169.254.169.254/hook',
  'https://100.64.0.1/hook',
  'https://0.0.0.0/hook',
  'https://224.0.0.1/hook',
  'https://localhost/hook',
  'https://a.localhost/hook',
  'https://localhost./hook',
  'https://[::1]/hook',
  'https://[::]/hook',
  'https://[fc00::1]/hook',
  'https://[fd00::1]/hook',
  'https://[fe80::1]/hook',
  'https://[ff02::1]/hook',
  'https://[::ffff:127.0.0.1]/hook',
  'https://[::ffff:7f00:1]/hook',
  'https://[::ffff:c0a8:1]/hook',
  'https://[::7f00:1]/hook',
];

describe('isBlockedAddress', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['10.0.0.5', 'private network'],
    ['169.254.169.254', 'link-local'],
    ['100.64.0.1', 'CGNAT'],
    ['0.0.0.0', 'unspecified'],
    ['224.0.0.1', 'multicast'],
    ['::1', 'loopback'],
    ['fe80::1', 'link-local'],
    ['fc00::1', 'unique local'],
    ['::ffff:127.0.0.1', 'mapped loopback'],
    ['::ffff:7f00:1', 'mapped loopback in hex'],
    ['::ffff:10.0.0.5', 'mapped private address'],
    ['not-an-ip', 'unparseable address'],
    ['198.18.0.1', 'benchmarking'],
    ['198.19.255.254', 'benchmarking upper edge'],
    ['192.0.0.1', 'IETF protocol assignments'],
    ['192.0.2.1', 'documentation network'],
    ['198.51.100.1', 'documentation network'],
    ['203.0.113.1', 'documentation network'],
    ['240.0.0.1', 'reserved space'],
    ['255.255.255.255', 'broadcast'],
    ['fec0::1', 'site-local'],
    ['64:ff9b::7f00:1', 'NAT64 to loopback'],
    ['64:ff9b::a00:5', 'NAT64 to a private address'],
    ['2002:7f00:1::', '6to4 to loopback'],
    ['2002:c0a8:101::', '6to4 to a private address'],
  ])('blocks %s (%s)', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '2606:4700::1111',
    '198.20.0.1',
    '192.1.0.1',
    '198.52.100.1',
    '203.114.113.1',
    '223.255.255.255',
    'fe10::1',
    '64:ff9b::808:808',
    '2002:808:808::',
  ])('allows the public address %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });

  it.each([
    'https://198.18.0.1/hook',
    'https://192.0.2.1/hook',
    'https://198.51.100.1/hook',
    'https://203.0.113.1/hook',
    'https://240.0.0.1/hook',
    'https://[fec0::1]/hook',
    'https://[64:ff9b::7f00:1]/hook',
    'https://[2002:7f00:1::]/hook',
  ])('refuses to save %s', (url) => {
    expect(rejection(url)).toMatchObject({ code: 'invalid_input' });
  });
});

describe('checkWebhookUrl', () => {
  it.each(blocked)('blocks %s', (url) => {
    expect(rejection(url)).toMatchObject({ code: 'invalid_input' });
  });

  it.each(['http://hooks.example.com/hook', 'ftp://hooks.example.com/hook'])(
    'rejects %s unless private URLs are enabled', (url) => {
      expect(rejection(url)).toMatchObject({ code: 'invalid_input' });
      if (url.startsWith('http://')) {
        expect(checkWebhookUrl(url, { allowPrivate: true }).protocol).toBe('http:');
      }
    },
  );

  it.each([
    'https://user:pass@example.com/hook',
    'https://user@example.com/hook',
    `https://example.com/${'x'.repeat(2048)}`,
    'not-a-url',
  ])('rejects %s for credentials, length or parse even with allowPrivate', (url) => {
    expect(rejection(url, true)).toMatchObject({ code: 'invalid_input' });
  });

  it.each([
    'https://example.com/hook?q=1',
    'https://example.com./hook',
    'https://[2606:4700::1111]/',
    'https://hooks.example.com/hook?token=1',
    'https://8.8.8.8/hook',
    'https://172.32.0.1/hook',
    'https://[2606:4700:4700::1111]/hook',
  ])('allows public endpoint %s', (url) => {
    expect(checkWebhookUrl(url, { allowPrivate: false }).toString()).toBe(url);
  });

  it.each([
    'http://localhost:3000/hook',
    'https://127.0.0.1/hook',
    'http://[::1]/hook',
    'http://10.0.0.5/hook',
  ])('allows %s only with allowPrivate', (url) => {
    expect(checkWebhookUrl(url, { allowPrivate: true }).toString()).toBe(url);
    expect(rejection(url)).toMatchObject({ code: 'invalid_input' });
  });

  it('allowPrivate unlocks alternate private-address spellings but not schemes or credentials', () => {
    for (const url of [
      'http://127.1', 'http://2130706433', 'http://0x7f000001',
      'http://[::ffff:127.0.0.1]', 'https://169.254.169.254',
      'https://100.64.0.1', 'https://0.0.0.0', 'https://localhost.',
      'https://foo.localhost', 'https://LOCALHOST',
    ]) {
      expect(checkWebhookUrl(url, { allowPrivate: true })).toBeInstanceOf(URL);
    }
    for (const url of ['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)',
      'https://user:pass@example.com']) {
      expect(rejection(url, true)).toMatchObject({ code: 'invalid_input' });
    }
  });
});
