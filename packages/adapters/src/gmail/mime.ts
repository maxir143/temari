import { randomUUID } from 'node:crypto';
import type { GmailMessage, GmailPart } from './api.ts';

type Header = { name: string; value: string };

export function encodeBase64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

export function decodeBase64Url(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

/** Header values are external input: never let a newline through into raw RFC 2822. */
function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/** RFC 2047: ASCII stays readable, non-ASCII is split into UTF-8 base64 words. */
export function encodeSubject(subject: string): string {
  const value = headerValue(subject);
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let chunk = '';
  let bytes = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8');
    if (chunk && bytes + size > 45) {
      words.push(`=?UTF-8?B?${Buffer.from(chunk, 'utf8').toString('base64')}?=`);
      chunk = '';
      bytes = 0;
    }
    chunk += character;
    bytes += size;
  }
  if (chunk) words.push(`=?UTF-8?B?${Buffer.from(chunk, 'utf8').toString('base64')}?=`);
  return words.join(' ');
}

export function decodeSubject(value: string): string {
  const words = [...value.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi)];
  if (words.length === 0) return headerValue(value);
  return Buffer.from(words.map((match) => match[1]).join(''), 'base64').toString('utf8');
}

function chunks(value: string, size: number): string[] {
  return value.match(new RegExp(`.{1,${size}}`, 'g')) ?? [''];
}

/** Build the base64url RFC 2822 message Gmail expects in `messages/send`. */
export function buildRawMessage(input: {
  from: string;
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
  threadId?: string;
  now?: Date;
}): { raw: string; threadId?: string } {
  const headers = [
    `From: ${headerValue(input.from)}`,
    `To: ${headerValue(input.to)}`,
    `Subject: ${encodeSubject(input.subject)}`,
    `Date: ${(input.now ?? new Date()).toUTCString()}`,
    `Message-ID: <${randomUUID()}@temari.local>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ];
  if (input.inReplyTo) headers.push(`In-Reply-To: ${headerValue(input.inReplyTo)}`);
  if (input.references) headers.push(`References: ${headerValue(input.references)}`);

  const body = chunks(Buffer.from(input.body, 'utf8').toString('base64'), 76).join('\r\n');
  const raw = `${headers.join('\r\n')}\r\n\r\n${body}\r\n`;
  return {
    raw: encodeBase64Url(raw),
    ...(input.threadId ? { threadId: input.threadId } : {}),
  };
}

export function gmailHeader(headers: Header[], name: string): string | undefined {
  const wanted = name.toLowerCase();
  return headers.find((header) => header.name.toLowerCase() === wanted)?.value;
}

/** Accept both `"Broker <broker@example.com>"` and a bare address. */
export function extractEmailAddress(header: string | undefined): string | null {
  if (!header) return null;
  const value = /<([^<>]+)>/.exec(header)?.[1] ?? header;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/** A malformed numeric entity must not abort decoding of an otherwise readable body. */
function numericEntity(code: number): string {
  return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF
    && !(code >= 0xD800 && code <= 0xDFFF)
    ? String.fromCodePoint(code)
    : '\uFFFD';
}

function decodeHtml(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => numericEntity(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => numericEntity(Number(code)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Prefer the text/plain part; fall back to stripping tags from text/html. */
export function decodeGmailBody(message: GmailMessage): string {
  const parts: GmailPart[] = [];
  const collect = (nodes: GmailPart[]): void => {
    for (const part of nodes) {
      parts.push(part);
      if (part.parts) collect(part.parts);
    }
  };
  if (message.payload.parts) collect(message.payload.parts);
  if (message.payload.body?.data) {
    parts.push({
      mimeType: message.payload.mimeType ?? message.payload.body.mimeType,
      body: message.payload.body,
    });
  }

  const plain = parts.find((part) => part.mimeType === 'text/plain' && part.body?.data);
  const html = parts.find((part) => part.mimeType === 'text/html' && part.body?.data);
  const part = plain ?? html;
  if (!part?.body?.data) return '';
  const text = decodeBase64Url(part.body.data);
  return part.mimeType === 'text/html' ? decodeHtml(text) : text;
}
