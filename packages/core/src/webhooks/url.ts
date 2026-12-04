import { isIP, isIPv4 } from 'node:net';
import { CommandError } from '../errors.ts';

export type WebhookUrlOptions = { allowPrivate: boolean };

type Ipv4 = [number, number, number, number];

function invalid(message: string): CommandError {
  return new CommandError('invalid_input', message);
}

function ipv4Bytes(host: string): Ipv4 | null {
  if (!isIPv4(host)) return null;
  return host.split('.').map(Number) as Ipv4;
}

/** Includes loopback, private, link-local, CGNAT, documentation, benchmarking and reserved space. */
function isBlockedIpv4([a, b, c]: Ipv4): boolean {
  return a === 0 || a === 10 || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 198 && (b === 18 || b === 19)) // benchmarking 198.18.0.0/15
    || (a === 192 && b === 0 && (c === 0 || c === 2)) // IETF protocol assignments and docs
    || (a === 198 && b === 51 && c === 100) // documentation 198.51.100.0/24
    || (a === 203 && b === 0 && c === 113) // documentation 203.0.113.0/24
    || a >= 224; // multicast (224/4) plus reserved space (240/4, including 255.255.255.255)
}

function parseV6Groups(part: string): number[] | null {
  if (part === '') return [];
  const groups: number[] = [];
  for (const group of part.split(':')) {
    // URL normalizes embedded dotted addresses into hex groups, but a direct
    // call with an IPv4 tail must be understood too.
    if (group.includes('.')) {
      if (!isIPv4(group)) return null;
      const [a, b, c, d] = group.split('.').map(Number) as Ipv4;
      groups.push((a << 8) | b, (c << 8) | d);
    } else {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
  }
  return groups;
}

function ipv6Bytes(host: string): number[] | null {
  if (isIP(host) !== 6) return null;
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const head = parseV6Groups(halves[0]!);
  const tail = halves.length === 2 ? parseV6Groups(halves[1]!) : [];
  if (!head || !tail) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;

  const bytes: number[] = [];
  for (const group of [...head, ...Array<number>(missing).fill(0), ...tail]) {
    bytes.push(group >> 8, group & 0xff);
  }
  return bytes;
}

function isBlockedIpv6(bytes: number[]): boolean {
  const zerosBefore = (n: number): boolean => bytes.slice(0, n).every((byte) => byte === 0);

  if (zerosBefore(10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    // IPv4-mapped: ::ffff:127.0.0.1 and its normalized ::ffff:7f00:1 form.
    return isBlockedIpv4([bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!]);
  }
  return zerosBefore(12) // unspecified, loopback and IPv4-compatible space
    || (bytes[0]! & 0xfe) === 0xfc // fc00::/7 unique local
    || (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) // fe80::/10 link-local
    || (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) // fec0::/10 site-local
    || bytes[0] === 0xff // multicast
    || (bytes[0] === 0 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b
      && bytes.slice(4, 12).every((byte) => byte === 0)
      && isBlockedIpv4([bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!])) // NAT64 with a blocked embedded IPv4
    || (bytes[0] === 0x20 && bytes[1] === 0x02
      && isBlockedIpv4([bytes[2]!, bytes[3]!, bytes[4]!, bytes[5]!])); // 2002::/16 6to4
}

/** Shared by save-time URL checks and fetch-time DNS results. Unknown forms fail closed. */
export function isBlockedAddress(address: string): boolean {
  const v4 = ipv4Bytes(address);
  if (v4) return isBlockedIpv4(v4);
  const v6 = ipv6Bytes(address);
  return v6 ? isBlockedIpv6(v6) : true;
}

/**
 * Save-time SSRF guard: pure, no DNS. Fetch-time resolution stays with the
 * delivery worker. `allowPrivate` is for local tests and smoke only.
 */
export function checkWebhookUrl(raw: string, { allowPrivate }: WebhookUrlOptions): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) {
    throw invalid('webhook URL must be at most 2048 characters');
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid('webhook URL must be an absolute URL');
  }
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
    throw invalid('webhook URL must use https');
  }
  if (url.username || url.password) {
    throw invalid('webhook URL must not contain credentials');
  }
  if (allowPrivate) return url;

  // URL normalizes decimal, octal and hex IPv4 forms to dotted quads.
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw invalid('webhook URL must not use localhost');
  }

  const v4 = ipv4Bytes(host);
  if (v4 && isBlockedIpv4(v4)) throw invalid('webhook URL must use a public host');

  const v6 = ipv6Bytes(host);
  if (v6 && isBlockedIpv6(v6)) throw invalid('webhook URL must use a public host');

  return url;
}
