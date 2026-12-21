import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import {
  EventEnvelope,
  webhookDeliveryRequestedV1,
  type EventEnvelope as Envelope,
} from '@temari/contracts';
import { newId, type Db, type SecretKey } from '@temari/core';
import { encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubscribers } from './subscribers.ts';
import {
  createPinnedLookup,
  createWebhookDelivery,
  type WebhookLookup,
} from './webhooks.ts';

type LookupResult = {
  error: Error | null;
  address?: string | LookupAddress[];
  family?: number;
};

function invokeLookup(
  fn: LookupFunction,
  hostname = 'hooks.example.com',
  options: Parameters<LookupFunction>[1] = {},
): Promise<LookupResult> {
  return new Promise((resolve) => {
    fn(hostname, options, (error, address, family) => resolve({ error, address, family }));
  });
}

const accountId = '018f0000-0000-7000-8000-00000000000a';
const otherAccount = '018f0000-0000-7000-8000-00000000000b';
const secretsKey: SecretKey = `${'a'.repeat(43)}=`;
const secret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
const nowMs = Date.parse('2026-12-04T00:00:00.000Z');
const publicLookup: WebhookLookup = vi.fn(async () => [{ address: '8.8.8.8', family: 4 }]);

function lookupWith(...addresses: string[]): WebhookLookup {
  return vi.fn(async () => addresses.map((address): LookupAddress => ({
    address,
    family: address.includes(':') ? 6 : 4,
  }))) as WebhookLookup;
}

type FetchCall = [input: string | URL | Request, init?: RequestInit];

function deliveryEnvelope(subscriptionId: string): Envelope {
  const original = EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.lead.ingested.v1',
    source: `temari/accounts/${accountId}`,
    subject: 'lead/018f0000-0000-7000-8000-00000000000c',
    time: '2026-12-04T00:00:00.000Z',
    data: { lead_id: '018f0000-0000-7000-8000-00000000000c', source: 'api' },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.webhook.delivery_requested.v1',
    source: `temari/accounts/${accountId}`,
    subject: `webhook_subscription/${subscriptionId}`,
    time: '2026-12-04T00:00:00.000Z',
    data: { subscription_id: subscriptionId, event: original },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
}

describe('webhook delivery', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values([
      { id: accountId, email: 'a@example.test', name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
      { id: otherAccount, email: 'b@example.test', name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
    ]);
  }, 30_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function subscribe(
    url = 'https://hooks.example.com/temari',
    status = 'active',
    deletedAt: Date | null = null,
    account = accountId,
  ): Promise<string> {
    const id = newId();
    await db.insert(schema.webhookSubscriptions).values({
      id,
      accountId: account,
      url,
      eventTypes: ['temari.lead.ingested.v1'],
      secretCiphertext: encryptSecret(secret, secretsKey),
      status,
      deletedAt,
      createdBy: 'test',
    });
    return id;
  }

  function fetchMock(status = 200) {
    const calls: FetchCall[] = [];
    const impl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push([input, init]);
      return new Response('ok', { status });
    });
    return { impl: impl as unknown as typeof fetch, calls };
  }

  function delivery(
    subscriptionId: string,
    overrides: {
      fetchImpl?: typeof fetch;
      lookup?: WebhookLookup;
      allowPrivate?: boolean;
      lookupTimeoutMs?: number;
    } = {},
  ) {
    return createWebhookDelivery({
      db,
      secretsKey,
      fetchImpl: overrides.fetchImpl ?? fetchMock().impl,
      lookup: overrides.lookup ?? publicLookup,
      now: () => nowMs,
      allowPrivate: overrides.allowPrivate,
      lookupTimeoutMs: overrides.lookupTimeoutMs,
    })(deliveryEnvelope(subscriptionId));
  }

  it('puts each fan-out delivery in its subscription lane', async () => {
    const subscriptionId = await subscribe();
    const original = webhookDeliveryRequestedV1.data.parse(
      deliveryEnvelope(subscriptionId).data,
    ).event;
    const fanout = createSubscribers({
      db,
    })['temari.lead.ingested.v1']?.[0];

    await fanout?.(original);

    const rows = (await db.select().from(schema.outbox))
      .filter((row) => row.type === webhookDeliveryRequestedV1.type);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.lane).toBe(`webhook:${subscriptionId}`);
  });

  it('posts the original envelope unchanged with a valid Standard Webhooks signature', async () => {
    const subscriptionId = await subscribe();
    const { impl, calls } = fetchMock();
    const lookup = vi.fn(async () => [{ address: '8.8.8.8', family: 4 }] as LookupAddress[]);
    const delivery = deliveryEnvelope(subscriptionId);
    const original = webhookDeliveryRequestedV1.data.parse(delivery.data).event;

    await createWebhookDelivery({
      db, secretsKey, fetchImpl: impl, lookup, now: () => nowMs,
    })(delivery);

    expect(calls).toHaveLength(1);
    const [target, init] = calls[0]!;
    expect(String(target)).toBe('https://hooks.example.com/temari');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect((init as RequestInit & { dispatcher?: unknown }).dispatcher).toBeDefined();

    const body = init?.body as string;
    expect(body).toBe(JSON.stringify(original));
    const headers = init?.headers as Record<string, string>;
    const timestamp = String(Math.floor(nowMs / 1000));
    const expected = createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64'))
      .update(`${original.id}.${timestamp}.${body}`)
      .digest('base64');
    expect(headers).toEqual({
      'content-type': 'application/json',
      'user-agent': 'Temari-Webhooks/1',
      'webhook-id': original.id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${expected}`,
    });
  });

  it('throws on a 500 and logs the status', async () => {
    const subscriptionId = await subscribe();
    const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const { impl } = fetchMock(500);

    await expect(delivery(subscriptionId, { fetchImpl: impl })).rejects.toThrow('500');
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      event: 'webhook.failed', subscription_id: subscriptionId, status: 500,
    });
  });

  it.each([[429, true], [503, true], [400, false], [404, false], [302, false]])(
    'flags status %i as retryable=%s for the lane',
    async (status, retryable) => {
      const subscriptionId = await subscribe();
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const { impl } = fetchMock(status);
      await expect(delivery(subscriptionId, { fetchImpl: impl })).rejects
        .toMatchObject(retryable ? { retryable: true } : { retryable: false });
    },
  );

  it('flags a network failure as retryable', async () => {
    const subscriptionId = await subscribe();
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const impl = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(delivery(subscriptionId, { fetchImpl: impl })).rejects.toMatchObject({ retryable: true });
  });

  it('throws on a redirect without following it', async () => {
    const subscriptionId = await subscribe();
    const { impl, calls } = fetchMock(302);

    await expect(delivery(subscriptionId, { fetchImpl: impl })).rejects.toThrow('302');
    expect(calls).toHaveLength(1);
  });

  it('throws on a timeout', async () => {
    const subscriptionId = await subscribe();
    const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const impl = vi.fn(async () => {
      throw new Error('timeout');
    }) as unknown as typeof fetch;

    await expect(delivery(subscriptionId, { fetchImpl: impl })).rejects.toThrow('timeout');
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      event: 'webhook.failed', subscription_id: subscriptionId, status: 0,
    });
  });

  it('rejects a mixed DNS answer containing a blocked address before it can be used', async () => {
    const lookup = vi.fn(async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ] as LookupAddress[]);
    const pinned = createPinnedLookup({ allowPrivate: false, lookup });

    const single = await invokeLookup(pinned);
    expect(single.error?.message).toContain('blocked');
    expect(single.address).toBeFalsy();
    const all = await invokeLookup(pinned, 'hooks.example.com', { all: true });
    expect(all.error?.message).toContain('blocked');
    expect(all.address).toBeFalsy();
    expect(lookup).toHaveBeenCalledWith('hooks.example.com', { all: true });
  });

  it('connects to the address it checked', async () => {
    const lookup = vi.fn(async () => [{ address: '8.8.8.8', family: 4 }] as LookupAddress[]);
    const result = await invokeLookup(
      createPinnedLookup({ allowPrivate: false, lookup }),
      'hooks.example.com',
      { family: 4 },
    );

    expect(result.error).toBeNull();
    expect(result.address).toBe('8.8.8.8');
    expect(result.family).toBe(4);
  });

  it('bounds a DNS lookup that never resolves', async () => {
    const lookup = vi.fn(() => new Promise<LookupAddress[]>(() => {})) as WebhookLookup;
    const started = Date.now();
    const result = await invokeLookup(
      createPinnedLookup({ allowPrivate: false, lookup, timeoutMs: 20 }),
    );

    expect(result.error?.message).toContain('timed out after 20ms');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('fetches with allowPrivate even for http and a private address', async () => {
    const subscriptionId = await subscribe('http://localhost:3100/hook');
    const { impl, calls } = fetchMock();
    const lookup = vi.fn(async () => [{ address: '10.0.0.5', family: 4 }] as LookupAddress[]);

    await delivery(subscriptionId, { fetchImpl: impl, lookup, allowPrivate: true });

    expect(calls).toHaveLength(1);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('does not fetch for a deleted or disabled subscription', async () => {
    const deleted = await subscribe('https://hooks.example.com/temari', 'active', new Date());
    const disabled = await subscribe('https://other.example.com/hook', 'disabled');
    const { impl, calls } = fetchMock();

    await delivery(deleted, { fetchImpl: impl });
    await delivery(disabled, { fetchImpl: impl });

    expect(calls).toEqual([]);
  });

  it('cancels both failed and successful response bodies', async () => {
    const subscriptionId = await subscribe();
    const cancel = vi.fn(async () => {});
    const failedResponse = { status: 500, body: { cancel } } as unknown as Response;
    await expect(delivery(subscriptionId, {
      fetchImpl: vi.fn(async () => failedResponse) as unknown as typeof fetch,
    })).rejects.toThrow('500');
    expect(cancel).toHaveBeenCalledOnce();

    const okCancel = vi.fn(async () => {});
    const okResponse = { status: 200, body: { cancel: okCancel } } as unknown as Response;
    await delivery(subscriptionId, {
      fetchImpl: vi.fn(async () => okResponse) as unknown as typeof fetch,
    });
    expect(okCancel).toHaveBeenCalledOnce();
  });

  it('fails a delivery within the DNS timeout instead of stalling the batch', async () => {
    const server = createServer((_request, response) => response.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const subscriptionId = await subscribe(`http://hook.test:${port}/hook`);
      const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const never = vi.fn(() => new Promise<LookupAddress[]>(() => {})) as WebhookLookup;
      const started = Date.now();

      await expect(delivery(subscriptionId, {
        fetchImpl: fetch, lookup: never, allowPrivate: true, lookupTimeoutMs: 30,
      })).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(5000);
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
        event: 'webhook.failed', subscription_id: subscriptionId, status: 0,
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it('delivers through the subscriber registered by createSubscribers', async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      response.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const subscriptionId = await subscribe(`http://hook.test:${port}/hook`);
      const lookup = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }] as LookupAddress[]);

      await expect(createWebhookDelivery({
        db, secretsKey, lookup, now: () => nowMs, allowPrivate: true,
      })(deliveryEnvelope(subscriptionId))).resolves.toBeUndefined();
      expect(requests).toEqual(['/hook']);

      const subs = createSubscribers({
        db,
        secretsKey,
        webhook: { allowPrivate: true, lookup },
      });
      const deliver = subs['temari.webhook.delivery_requested.v1']?.[0];
      await expect(deliver?.(deliveryEnvelope(subscriptionId))).resolves.toBeUndefined();
      expect(requests).toEqual(['/hook', '/hook']);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  describe('pinned DNS lookup', () => {
    it.each([
      '10.0.0.5',
      '127.0.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      'fe80::1',
      'fc00::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.5',
    ])('rejects a DNS answer containing %s before a socket is opened', async (blockedAddress) => {
      const lookup = lookupWith('8.8.8.8', blockedAddress);
      const pinned = createPinnedLookup({ allowPrivate: false, lookup });

      const single = await invokeLookup(pinned);
      expect(single.error?.message).toContain('blocked');
      expect(single.address).toBeFalsy();
      const all = await invokeLookup(pinned, 'hooks.example.com', { all: true });
      expect(all.error?.message).toContain('blocked');
      expect(all.address).toBeFalsy();
      expect(lookup).toHaveBeenCalledWith('hooks.example.com', { all: true });
    });

    it('pins an address from an all-public DNS answer', async () => {
      const pinned = createPinnedLookup({
        allowPrivate: false,
        lookup: lookupWith('8.8.8.8', '2606:4700::1111'),
      });

      const all = await invokeLookup(pinned, 'hooks.example.com', { all: true });
      expect(all.error).toBeNull();
      expect(all.address).toEqual([
        { address: '8.8.8.8', family: 4 },
        { address: '2606:4700::1111', family: 6 },
      ]);
      const v6 = await invokeLookup(pinned, 'hooks.example.com', { family: 6 });
      expect(v6).toMatchObject({ error: null, address: '2606:4700::1111', family: 6 });
    });
  });

  it.each([301, 303, 307, 308])('throws on a %i redirect without following it', async (status) => {
    const subscriptionId = await subscribe();
    const { impl, calls } = fetchMock(status);

    await expect(delivery(subscriptionId, { fetchImpl: impl })).rejects.toThrow(String(status));
    expect(calls).toHaveLength(1);
  });

  it('never logs the secret, signature or body on success, block or failure', async () => {
    const subscriptionId = await subscribe();
    const original = webhookDeliveryRequestedV1.data.parse(
      deliveryEnvelope(subscriptionId).data,
    ).event;
    const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const error = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const ok = fetchMock(200);
    await delivery(subscriptionId, { fetchImpl: ok.impl });
    // oxlint-disable-next-line no-unsafe-optional-chaining — undefined call fails the test loudly anyway
    const signature = (ok.calls[0]?.[1]?.headers as Record<string, string>)['webhook-signature']!;
    const sentBody = ok.calls[0]?.[1]?.body as string;

    await delivery(subscriptionId, {
      fetchImpl: fetchMock().impl, lookup: lookupWith('10.0.0.5'),
    });
    const failing = fetchMock(500);
    await expect(delivery(subscriptionId, { fetchImpl: failing.impl })).rejects.toThrow('500');

    const output = [...log.mock.calls, ...error.mock.calls]
      .map((args) => args.map(String).join(' ')).join('\n');
    expect(output).not.toContain(secret);
    expect(output).not.toContain(secret.slice('whsec_'.length));
    expect(output).not.toContain(signature);
    expect(output).not.toContain(sentBody);
    expect(output).not.toContain(JSON.stringify(original));
  });

  it('does not deliver to a subscription of another account', async () => {
    const subscriptionId = await subscribe(
      'https://hooks.example.com/hook', 'active', null, otherAccount,
    );
    const { impl, calls } = fetchMock();

    await expect(delivery(subscriptionId, { fetchImpl: impl })).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });
});
