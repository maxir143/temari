import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MEDIA_MAX_BYTES,
  fetchMedia,
  mediaPolicyFromEnv,
  signMediaRequest,
  type MediaPolicy,
} from './media-fetch.ts';

const LOCAL: MediaPolicy = { allowedDomains: ['127.0.0.1'], httpsOnly: false };
const SECRET = `whsec_${Buffer.from('first-media-key-bytes').toString('base64')}`;
const SECRET_2 = `whsec_${Buffer.from('second-media-key').toString('base64')}`;
const NOW_MS = 1_700_000_000_000;

type Route = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server;
let base: string;
let requests: IncomingMessage[];
let route: Route;

beforeEach(async () => {
  requests = [];
  route = (_req, res) => { res.end('ok'); };
  server = createServer((req, res) => {
    requests.push(req);
    route(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function expectedSignature(id: string, timestamp: number, url: string, secret: string): string {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${url}`).digest('base64')}`;
}

/** Real network, but every hop is reported before it is requested. */
function recording(calls: string[]): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(String(url));
    return fetch(url, init);
  }) as typeof fetch;
}

describe('fetchMedia', () => {
  it('downloads the body with a signature that verifies and the bare media type', async () => {
    route = (_req, res) => {
      res.writeHead(200, { 'content-type': 'Image/JPEG; charset=binary' });
      res.end(Buffer.from([1, 2, 3]));
    };

    const result = await fetchMedia({ url: `${base}/files/a.jpg`, policy: LOCAL, secrets: [SECRET], now: () => NOW_MS });

    expect(result).toEqual({ ok: true, data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' });
    const headers = requests[0]!.headers;
    expect(headers['user-agent']).toBe('Temari-Media/1');
    expect(headers['webhook-timestamp']).toBe('1700000000');
    expect(headers['webhook-signature']).toBe(
      expectedSignature(headers['webhook-id'] as string, 1_700_000_000, `${base}/files/a.jpg`, SECRET),
    );
  });

  it('gives one signature per secret, space separated', async () => {
    await fetchMedia({ url: `${base}/a`, policy: LOCAL, secrets: [SECRET, SECRET_2], now: () => NOW_MS });

    const headers = requests[0]!.headers;
    const id = headers['webhook-id'] as string;
    const url = `${base}/a`;
    expect(headers['webhook-signature']).toBe(
      `${expectedSignature(id, 1_700_000_000, url, SECRET)} ${expectedSignature(id, 1_700_000_000, url, SECRET_2)}`,
    );
  });

  it('signs the exact link the host sent, even when URL parsing changes its text', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), headers: init?.headers as Record<string, string> });
      return new Response('ok', { headers: { 'content-type': 'image/jpeg' } });
    }) as typeof fetch;
    const link = 'https://files.example.com?x=1';

    const result = await fetchMedia({
      url: link, policy: { allowedDomains: [], httpsOnly: false }, secrets: [SECRET], now: () => NOW_MS, fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(seen[0]!.url).toBe('https://files.example.com/?x=1');
    const headers = seen[0]!.headers;
    expect(headers['webhook-signature']).toBe(
      expectedSignature(headers['webhook-id']!, 1_700_000_000, link, SECRET),
    );
  });

  it('sends no signature headers without secrets', () => {
    expect(signMediaRequest({ url: 'https://x.test/a', secrets: [], id: 'id', timestamp: 1 })).toEqual({});
  });

  it('allows an allowed entry and its subdomains, and blocks another host and a look-alike', async () => {
    const policy: MediaPolicy = { allowedDomains: ['example.com'], httpsOnly: false };
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      return new Response('x');
    }) as typeof fetch;

    expect((await fetchMedia({ url: 'https://example.com/a', policy, secrets: [], fetchImpl: fakeFetch })).ok).toBe(true);
    expect((await fetchMedia({ url: 'https://files.example.com/a', policy, secrets: [], fetchImpl: fakeFetch })).ok).toBe(true);
    expect(await fetchMedia({ url: 'https://other.org/a', policy, secrets: [], fetchImpl: fakeFetch }))
      .toEqual({ ok: false, reason: 'blocked' });
    expect(await fetchMedia({ url: 'https://badexample.com/a', policy, secrets: [], fetchImpl: fakeFetch }))
      .toEqual({ ok: false, reason: 'blocked' });
    expect(calls).toEqual(['https://example.com/a', 'https://files.example.com/a']);
  });

  it('refuses a redirect to a blocked host without requesting it', async () => {
    route = (_req, res) => {
      res.writeHead(302, { location: 'http://evil.example.org/x' });
      res.end();
    };
    const calls: string[] = [];

    const result = await fetchMedia({ url: `${base}/r`, policy: LOCAL, secrets: [], fetchImpl: recording(calls) });

    expect(result).toEqual({ ok: false, reason: 'blocked' });
    expect(calls).toEqual([`${base}/r`]);
  });

  it('follows a redirect within policy and signs only the first hop', async () => {
    route = (req, res) => {
      if (req.url === '/r') {
        res.writeHead(302, { location: '/final' });
        res.end();
      } else {
        res.end(Buffer.from([9]));
      }
    };

    const result = await fetchMedia({ url: `${base}/r`, policy: LOCAL, secrets: [SECRET], now: () => NOW_MS });

    expect(result).toEqual({ ok: true, data: new Uint8Array([9]), mediaType: undefined });
    expect(requests).toHaveLength(2);
    expect(requests[0]!.headers['webhook-signature']).toBeDefined();
    expect(requests[1]!.headers['webhook-signature']).toBeUndefined();
  });

  it('stops after three redirects', async () => {
    route = (_req, res) => {
      res.writeHead(302, { location: '/loop' });
      res.end();
    };

    const result = await fetchMedia({ url: `${base}/loop`, policy: LOCAL, secrets: [] });

    expect(result).toEqual({ ok: false, reason: 'http_error' });
    expect(requests).toHaveLength(4);
  });

  it('blocks http when httpsOnly is on, without a request', async () => {
    const result = await fetchMedia({
      url: `${base}/a`,
      policy: { allowedDomains: [], httpsOnly: true },
      secrets: [],
    });

    expect(result).toEqual({ ok: false, reason: 'blocked' });
    expect(requests).toHaveLength(0);
  });

  it('refuses a body too large when content-length says so', async () => {
    route = (_req, res) => {
      res.writeHead(200, { 'content-length': String(MEDIA_MAX_BYTES + 1) });
      res.end(Buffer.alloc(MEDIA_MAX_BYTES + 1));
    };

    expect(await fetchMedia({ url: `${base}/big`, policy: LOCAL, secrets: [] }))
      .toEqual({ ok: false, reason: 'too_large' });
  });

  it('refuses a body too large when content-length is missing', async () => {
    route = (_req, res) => {
      res.writeHead(200, { 'transfer-encoding': 'chunked' });
      const half = Buffer.alloc(Math.ceil((MEDIA_MAX_BYTES + 1) / 2));
      res.write(half);
      res.end(half);
    };

    expect(await fetchMedia({ url: `${base}/big`, policy: LOCAL, secrets: [] }))
      .toEqual({ ok: false, reason: 'too_large' });
  });

  it('times out a slow body', async () => {
    route = (_req, res) => {
      res.writeHead(200, { 'transfer-encoding': 'chunked' });
      res.write('abc');
    };

    expect(await fetchMedia({ url: `${base}/slow`, policy: LOCAL, secrets: [], timeoutMs: 200 }))
      .toEqual({ ok: false, reason: 'timeout' });
  });

  it('reports a 404 as http_error', async () => {
    route = (_req, res) => {
      res.writeHead(404);
      res.end('nope');
    };

    expect(await fetchMedia({ url: `${base}/missing`, policy: LOCAL, secrets: [] }))
      .toEqual({ ok: false, reason: 'http_error' });
  });
});

describe('mediaPolicyFromEnv', () => {
  it('trims, lower-cases and reads the https toggle', () => {
    expect(mediaPolicyFromEnv({
      MEDIA_ALLOWED_DOMAINS: ' Example.com , files.example.org ,',
      MEDIA_HTTPS_ONLY: '1',
    })).toEqual({ allowedDomains: ['example.com', 'files.example.org'], httpsOnly: true });
  });

  it('allows everything over either scheme when unset', () => {
    expect(mediaPolicyFromEnv({})).toEqual({ allowedDomains: [], httpsOnly: false });
    expect(mediaPolicyFromEnv({ MEDIA_HTTPS_ONLY: 'true' }).httpsOnly).toBe(false);
  });

  it.each(['https://example.com', 'example.com/path', 'example.com:8443', '*.example.com'])(
    'throws on %s, naming the variable',
    (entry) => {
      expect(() => mediaPolicyFromEnv({ MEDIA_ALLOWED_DOMAINS: `ok.com,${entry}` }))
        .toThrow('MEDIA_ALLOWED_DOMAINS');
    },
  );
});
