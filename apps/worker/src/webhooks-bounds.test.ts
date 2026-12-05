import type { LookupAddress } from 'node:dns';
import { EventEnvelope, webhookDeliveryRequestedV1, type EventEnvelope as Envelope } from '@temari/contracts';
import { newId, type Db, type SecretKey } from '@temari/core';
import { encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createWebhookDelivery,
  WEBHOOK_DNS_TIMEOUT_MS,
  WEBHOOK_FETCH_TIMEOUT_MS,
} from './webhooks.ts';

const accountId = '018f0000-0000-7000-8000-00000000000b';
const secretsKey: SecretKey = `${'a'.repeat(43)}=`;
const secret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
const nowMs = Date.parse('2026-12-04T00:00:00.000Z');

type DispatcherInit = RequestInit & { dispatcher: { close: () => Promise<void> } };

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
    temaricorrelation: 'cmd_bounds',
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
    temaricorrelation: 'cmd_bounds',
  });
}

describe('webhook delivery resource bounds', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(schema.accounts).values({
      id: accountId,
      name: 'Bounds',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
  }, 30_000);

  afterEach(() => vi.restoreAllMocks());

  async function subscribe(): Promise<string> {
    const id = newId();
    await db.insert(schema.webhookSubscriptions).values({
      id,
      accountId,
      url: 'https://hooks.example.com/temari',
      eventTypes: ['temari.lead.ingested.v1'],
      secretCiphertext: encryptSecret(secret, secretsKey),
      status: 'active',
      createdBy: 'test',
    });
    return id;
  }

  function deliverWith(
    subscriptionId: string,
    status: number,
    close: () => Promise<void>,
  ) {
    const initSeen: DispatcherInit[] = [];
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const typed = init as DispatcherInit;
      initSeen.push(typed);
      typed.dispatcher.close = close as unknown as () => Promise<void>;
      return new Response('body', { status });
    }) as unknown as typeof fetch;
    const lookup = vi.fn(async () => [{ address: '8.8.8.8', family: 4 }] as LookupAddress[]);
    const delivery = createWebhookDelivery({
      db, secretsKey, fetchImpl, lookup, now: () => nowMs,
    });
    return { promise: delivery(deliveryEnvelope(subscriptionId)), initSeen, close };
  }

  it('uses a 3s DNS bound and a 10s POST abort signal', () => {
    expect(WEBHOOK_DNS_TIMEOUT_MS).toBe(3_000);
    expect(WEBHOOK_FETCH_TIMEOUT_MS).toBe(10_000);
  });

  it('passes an unexpired 10s abort signal and closes the dispatcher on success', async () => {
    const subscriptionId = await subscribe();
    const close = vi.fn(async () => {});
    const { promise, initSeen } = deliverWith(subscriptionId, 200, close);

    await expect(promise).resolves.toBeUndefined();
    expect(initSeen).toHaveLength(1);
    expect(initSeen[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(initSeen[0]!.signal?.aborted).toBe(false);
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes the dispatcher when a non-2xx delivery throws', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const subscriptionId = await subscribe();
    const close = vi.fn(async () => {});
    const { promise } = deliverWith(subscriptionId, 503, close);

    await expect(promise).rejects.toThrow('503');
    expect(close).toHaveBeenCalledOnce();
  });
});
