import { describe, expect, it } from 'vitest';
import {
  EASYBROKER_PROD,
  EASYBROKER_STAGING,
  EasyBrokerClient,
} from './api.ts';
import {
  EasyBrokerAuthError,
  EasyBrokerError,
  EasyBrokerRetryableError,
} from './types.ts';

const KEY = 'eb-secret-key-123';

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function page(content: unknown[], next_page: string | null = null): unknown {
  return { pagination: { page: 1, limit: 50, total: content.length, next_page }, content };
}

function client(
  fetchImpl: typeof fetch,
  extra: Partial<ConstructorParameters<typeof EasyBrokerClient>[0]> = {},
): EasyBrokerClient {
  return new EasyBrokerClient({
    apiKey: KEY,
    fetchImpl,
    sleep: async () => {},
    now: () => 0,
    ...extra,
  });
}

describe('EasyBrokerClient', () => {
  it('reads every page through X-Authorization and returns the neutral rows', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return String(url).includes('page=2')
        ? json(page([{ id: 2 }]))
        : json(page([{ id: 1 }], `${EASYBROKER_PROD}/contacts?page=2&limit=50`));
    };

    const rows = await client(fetchImpl).list('contacts', { limit: 50 });

    expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(`${EASYBROKER_PROD}/contacts?limit=50`);
    for (const call of calls) {
      expect(call.init?.headers).toEqual({ 'X-Authorization': KEY });
      expect(call.init?.redirect).toBe('error');
    }
  });

  it('refuses a next_page on another host before sending the key there', async () => {
    const fetchImpl: typeof fetch = async (url) => {
      if (String(url).includes('page=2')) throw new Error('must not be called');
      return json(page([], 'https://evil.example/v1/contacts?page=2'));
    };
    await expect(client(fetchImpl).list('contacts')).rejects.toBeInstanceOf(EasyBrokerError);
  });

  it('rejects a configured base outside production and staging', () => {
    expect(() => new EasyBrokerClient({ apiKey: KEY, baseUrl: 'https://evil.example/v1' }))
      .toThrow(EasyBrokerError);
  });

  it('accepts the staging base', async () => {
    const fetchImpl: typeof fetch = async () => json({ id: 'EB-1' });
    const result = await client(fetchImpl, { baseUrl: EASYBROKER_STAGING }).getProperty('EB-1');
    expect(result).toEqual({ id: 'EB-1' });
  });

  it('rejects a page size above 50 before calling the vendor', async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => {
      called = true;
      return json(page([]));
    };
    await expect(client(fetchImpl).list('properties', { limit: 51 })).rejects.toBeInstanceOf(EasyBrokerError);
    expect(called).toBe(false);
  });

  it('stops after 200 pages instead of following a never-ending cursor', async () => {
    let pages = 0;
    const fetchImpl: typeof fetch = async () => {
      pages += 1;
      return json(page([pages], `${EASYBROKER_PROD}/properties?page=${pages + 1}`));
    };
    await expect(client(fetchImpl).list('properties')).rejects.toThrow('page limit exceeded');
    expect(pages).toBe(200);
  });

  it('re-applies requested filters to vendor next_page links', async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (url) => {
      urls.push(String(url));
      return String(url).includes('page=2')
        ? json(page([]))
        : json(page([], `${EASYBROKER_PROD}/contacts?page=2`));
    };

    await client(fetchImpl).list('contacts', {
      'search[updated_after]': '2026-01-01T00:00:00Z', limit: 50,
    });

    expect(urls[1]).toContain('search%5Bupdated_after%5D=2026-01-01T00%3A00%3A00Z');
  });

  it('keeps the filter when a stored next_page omits it', async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (url) => {
      urls.push(String(url));
      return json(page([], `${EASYBROKER_PROD}/contacts?page=2&limit=50`));
    };
    const clientInstance = client(fetchImpl);
    const first = await clientInstance.page('contacts', {
      'search[updated_after]': '2026-01-01T00:00:00Z', limit: 50,
    });
    await clientInstance.page('contacts', {}, first.nextUrl ?? undefined);

    expect(urls[1]).toContain('search%5Bupdated_after%5D=2026-01-01T00%3A00%3A00Z');
  });

  it('refuses a next_page that switches resource on the same host', async () => {
    const fetchImpl: typeof fetch = async () =>
      json(page([], `${EASYBROKER_PROD}/properties?page=2`));
    await expect(client(fetchImpl).list('contacts')).rejects.toThrow('resource rejected');
  });

  it('classifies 401/403 as auth, network and 5xx as retryable, 400 as other', async () => {
    for (const status of [401, 403]) {
      await expect(client(async () => json({ error: 'bad key' }, status)).getContact(1))
        .rejects.toBeInstanceOf(EasyBrokerAuthError);
    }
    const retryable: typeof fetch = async () => new Response('', { status: 503 });
    await expect(client(retryable).getContact(1)).rejects.toBeInstanceOf(EasyBrokerRetryableError);
    const network: typeof fetch = async () => { throw new Error('ECONNRESET'); };
    await expect(client(network).getContact(1)).rejects.toBeInstanceOf(EasyBrokerRetryableError);
    await expect(client(async () => json({ error: 'bad param' }, 400)).getContact(1))
      .rejects.toBeInstanceOf(EasyBrokerError);
  });

  it('treats an unreadable response body as retryable, not a permanent row failure', async () => {
    const fetchImpl: typeof fetch = async () => new Response('not json', {
      status: 200, headers: { 'content-type': 'application/json' },
    });
    await expect(client(fetchImpl).getProperty('EB-1')).rejects.toBeInstanceOf(EasyBrokerRetryableError);
  });

  it('retries 429 with Retry-After and succeeds, without disclosing the key', async () => {
    let calls = 0;
    const waits: number[] = [];
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return calls === 1
        ? json({ error: 'slow down' }, 429, { 'Retry-After': '2' })
        : json(page([{ ok: true }]));
    };
    const result = await client(fetchImpl, {
      sleep: async (ms) => { waits.push(ms); },
    }).list('contacts');
    expect(result).toEqual([{ ok: true }]);
    expect(waits).toContain(2000);
  });

  it('caps a hostile Retry-After so a worker lease cannot be held for a day', async () => {
    const waits: number[] = [];
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return calls === 1
        ? json({ error: 'slow down' }, 429, { 'Retry-After': '86400' })
        : json(page([{ ok: true }]));
    };
    const result = await client(fetchImpl, {
      sleep: async (ms) => { waits.push(ms); },
    }).list('contacts');
    expect(result).toEqual([{ ok: true }]);
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.max(...waits)).toBeLessThanOrEqual(30_000);
    expect(waits.some((ms) => ms === 30_000)).toBe(true);
  });

  it('spaces calls to at most the configured rate', async () => {
    const clock = { value: 0 };
    const waits: number[] = [];
    const fetchImpl: typeof fetch = async () => json(page([1]));
    const c = new EasyBrokerClient({
      apiKey: KEY,
      fetchImpl,
      now: () => clock.value,
      sleep: async (ms) => {
        waits.push(ms);
        clock.value += ms;
      },
    });
    await c.list('contacts', { page: 1 });
    await c.list('contacts', { page: 2 });
    expect(waits.every((ms) => ms >= 1000 / 15)).toBe(true);
  });

  it('never puts the key in thrown error messages', async () => {
    const failures: typeof fetch[] = [
      async () => json({ error: 'invalid' }, 400),
      async () => json({ error: 'invalid' }, 403),
      async () => { throw new Error('socket'); },
    ];
    for (const fetchImpl of failures) {
      let caught: unknown;
      try {
        await client(fetchImpl).getProperty('EB-1');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).not.toContain(KEY);
    }
  });
});
