import { describe, expect, it } from 'vitest';
import { checkWebhookUrl } from './url.ts';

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
    'http://localhost:3100/hook',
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
