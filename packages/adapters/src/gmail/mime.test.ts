import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gmailMessage } from './api.ts';
import {
  buildRawMessage,
  decodeBase64Url,
  decodeGmailBody,
  decodeSubject,
  encodeBase64Url,
  encodeSubject,
  extractEmailAddress,
  gmailHeader,
} from './mime.ts';

const plain = JSON.parse(readFileSync(
  new URL('./fixtures/message-plain.json', import.meta.url), 'utf8',
));
const html = JSON.parse(readFileSync(
  new URL('./fixtures/message-html.json', import.meta.url), 'utf8',
));

function rawHeaders(raw: string): Record<string, string> {
  const headerBlock = decodeBase64Url(raw).split('\r\n\r\n')[0]!;
  return Object.fromEntries(headerBlock.split('\r\n').map((line) => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
  }));
}

describe('Gmail MIME', () => {
  it('encodes and decodes base64url without padding', () => {
    const encoded = encodeBase64Url('¿Qué tal? 🌵');
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(encoded).not.toContain('=');
    expect(decodeBase64Url(encoded)).toBe('¿Qué tal? 🌵');
  });

  it('reads a plain body and its header receipts from a full message', () => {
    const message = gmailMessage.parse(plain);
    expect(decodeGmailBody(message)).toBe('Hola, ¿qué tal?');
    expect(extractEmailAddress(gmailHeader(message.payload.headers, 'from')))
      .toBe('ana@example.com');
    expect(gmailHeader(message.payload.headers, 'Message-ID')).toBe('<ana-1@example.com>');
    expect(message.threadId).toBe('gmail-thread-1');
  });

  it('strips tags when the message is html only', () => {
    expect(decodeGmailBody(gmailMessage.parse(html))).toBe('Hola mundo');
  });

  it('replaces out-of-range and surrogate numeric entities with U+FFFD', () => {
    const message = gmailMessage.parse({
      ...plain,
      payload: {
        headers: plain.payload.headers,
        mimeType: 'text/html',
        body: {
          mimeType: 'text/html',
          data: encodeBase64Url('a&#x110000;b &#xD800; c&#65;'),
        },
      },
    });

    expect(decodeGmailBody(message)).toBe('a\uFFFDb \uFFFD cA');
  });

  it('prefers text/plain over text/html in a multipart message', () => {
    const message = gmailMessage.parse({
      ...plain,
      payload: {
        headers: plain.payload.headers,
        parts: [
          { mimeType: 'text/html', body: { data: encodeBase64Url('<p>ignored</p>') } },
          { mimeType: 'text/plain', body: { data: encodeBase64Url('gana la plain') } },
        ],
      },
    });
    expect(decodeGmailBody(message)).toBe('gana la plain');
  });

  it('encodes non-ASCII subjects as RFC 2047 and round trips them', () => {
    const subject = 'Casa en Polanco 🌵 — quánto cuesta?';
    const built = buildRawMessage({
      from: 'broker@example.com', to: 'ana@example.com', subject, body: 'Hola',
    });
    const headers = rawHeaders(built.raw);
    expect(headers.subject).toContain('=?UTF-8?B?');
    expect(decodeSubject(headers.subject!)).toBe(subject);
    expect(decodeBase64Url(built.raw)).toContain('Content-Type: text/plain; charset=utf-8');
    expect(decodeBase64Url(built.raw)).toContain('Content-Transfer-Encoding: base64');
    const encodedBody = decodeBase64Url(built.raw).split('\r\n\r\n')[1]!.replace(/\r\n/g, '');
    expect(Buffer.from(encodedBody, 'base64').toString('utf8')).toBe('Hola');
  });

  it('splits encoded words on code points, never inside a UTF-8 sequence', () => {
    for (const subject of [`${'A'.repeat(44)}🌵B`, '🌵'.repeat(12)]) {
      const words = [...encodeSubject(subject).matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g)];
      expect(words.length).toBeGreaterThan(1);
      const parts = words.map((match) => {
        const bytes = Buffer.from(match[1]!, 'base64');
        expect(bytes.byteLength).toBeLessThanOrEqual(45);
        return bytes.toString('utf8');
      });
      expect(parts.every((part) => !part.includes('\ufffd'))).toBe(true);
      expect(parts.join('')).toBe(subject);
    }
    const boundary = encodeSubject(`${'A'.repeat(44)}🌵B`)
      .matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g);
    expect([...boundary].map((match) => Buffer.from(match[1]!, 'base64').toString('utf8')))
      .toEqual(['A'.repeat(44), '🌵B']);
  });

  it('keeps ASCII subjects readable and rejects header injection', () => {
    const built = buildRawMessage({
      from: 'broker@example.com',
      to: 'ana@example.com',
      subject: 'Re: Casa\r\nBcc: other@example.com',
      body: 'Hola',
    });
    expect(rawHeaders(built.raw).subject).toBe('Re: Casa Bcc: other@example.com');
  });

  it('sets reply headers, thread id and a UTF-8 body', () => {
    const built = buildRawMessage({
      from: 'broker@example.com',
      to: 'ana@example.com',
      subject: 'Re: Casa',
      body: 'Hola, ¿qué tal?',
      inReplyTo: '<ana-1@example.com>',
      references: '<ana-1@example.com>',
      threadId: 'gmail-thread-1',
      now: new Date('2026-12-03T00:00:00.000Z'),
    });
    const headers = rawHeaders(built.raw);

    expect(built.threadId).toBe('gmail-thread-1');
    expect(headers['in-reply-to']).toBe('<ana-1@example.com>');
    expect(headers.references).toBe('<ana-1@example.com>');
    expect(headers.date).toBe('Thu, 03 Dec 2026 00:00:00 GMT');
    const encodedBody = decodeBase64Url(built.raw).split('\r\n\r\n')[1]!.replace(/\r\n/g, '');
    expect(Buffer.from(encodedBody, 'base64').toString('utf8')).toBe('Hola, ¿qué tal?');
  });
});
