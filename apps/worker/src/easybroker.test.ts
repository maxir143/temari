import { createDefaultHandlers, executeCommand, newId, type Db } from '@temari/core';
import { createTestDb, decodeSecretsKey, encryptSecret, schema } from '@temari/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { drainOnce } from './drain.ts';
import { createEasyBrokerPoller } from './easybroker.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const SECRETS_KEY = decodeSecretsKey(`${'a'.repeat(43)}=`);
const API_KEY = 'eb-test-key';

const property = {
  public_id: 'EB-C1',
  title: 'Departamento en renta',
  property_type: 'Departamento',
  location: { name: 'Condesa, Ciudad de México', latitude: 19.4, longitude: -99.2 },
  operations: [{ type: 'rental', amount: 20000, currency: 'MXN' }],
  updated_at: '2026-01-01T00:00:00Z',
};
const contact = {
  id: 101,
  full_name: 'Ana Ruiz',
  phones: [{ phone: '5512345678' }],
  emails: [{ email: 'ana@example.com' }],
  status: 'Nuevo',
  updated_at: '2026-01-01T00:00:00Z',
};
const request = {
  id: 501,
  contact_id: 101,
  property_id: 'EB-C1',
  message: '¿Sigue disponible?',
  happened_at: '2026-01-01T01:00:00Z',
};

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
}

function page(content: unknown[]) {
  return { pagination: { limit: 50, page: 1, total: content.length, next_page: null }, content };
}

function fakeFetch() {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = url.pathname;
    if (path.endsWith('/properties')) return response(page([property]));
    if (path.endsWith('/listing_statuses')) {
      return response(page([{ public_id: 'EB-C1', status: 'published', updated_at: '2026-01-01T02:00:00Z' }]));
    }
    if (path.endsWith('/properties/EB-C1')) return response(property);
    if (path.endsWith('/contacts')) return response(page([{ id: 101 }]));
    if (path.endsWith('/contacts/101')) return response(contact);
    if (path.endsWith('/contact_requests')) return response(page([request]));
    throw new Error(`unexpected fetch: ${path}`);
  });
}

async function seed(db: Db, cursor?: string): Promise<string> {
  const connectionId = newId();
  await db.insert(schema.accounts).values({
    id: ACCOUNT, name: 'Broker', country: 'MX', timezone: 'America/Mexico_City',
  });
  await db.insert(schema.connections).values({
    id: connectionId,
    accountId: ACCOUNT,
    source: 'easybroker',
    name: 'EB',
    credentials: encryptSecret(JSON.stringify({ api_key: API_KEY }), SECRETS_KEY),
    status: 'active',
    ...(cursor ? { cursor } : {}),
  });
  return connectionId;
}

describe('EasyBroker poller', () => {
  it('loads properties and contacts once and fences the sync cursor', async () => {
    const db = await createTestDb();
    const connectionId = await seed(db);
    const fetchImpl = fakeFetch();
    const handlers = createDefaultHandlers({ secretsKey: SECRETS_KEY });
    const poller = createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl, handlers });
    const drain = async () => {
      const subs = createSubscribers({ db, handlers, mappers: createMappers(), mailer: { send: async () => {} } });
      for (let round = 0; round < 5; round += 1) {
        if (await drainOnce(db, subs) === 0) return;
      }
      throw new Error('outbox did not settle');
    };

    await poller.pollOnce(Date.now());
    await drain();

    const records = await db.select().from(schema.inboundRecords);
    const properties = await db.select().from(schema.properties);
    const leads = await db.select().from(schema.leads);
    const inquiries = await db.select().from(schema.leadInquiries);
    const connection = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    const cursor = JSON.parse(connection?.cursor ?? '{}') as Record<string, string>;

    expect(records).toHaveLength(4);
    expect(properties).toHaveLength(1);
    expect(leads).toHaveLength(1);
    expect(inquiries).toHaveLength(2);
    expect(Object.keys(cursor).sort()).toEqual(['contact_requests', 'contacts', 'properties', 'statuses']);

    // Release the finished lease, then replay with the stored watermark.
    if (!connection?.leaseOwner) throw new Error('test lease missing');
    await executeCommand(db, 'connection.release_lease', {
      connection_id: connectionId,
      owner: connection.leaseOwner,
    }, {
      accountId: ACCOUNT,
      actor: { type: 'system', id: 'test' },
      correlationId: 'easybroker_test',
    });
    await poller.pollOnce(Date.now() + 3_700_000);
    await drain();

    expect(await db.select().from(schema.inboundRecords)).toHaveLength(4);
    expect(await db.select().from(schema.leads)).toHaveLength(1);
    expect(await db.select().from(schema.leadInquiries)).toHaveLength(2);
  });

  it('keeps successful streams progressing when another stream fails', async () => {
    const db = await createTestDb();
    const connectionId = await seed(db);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/properties') || path.endsWith('/listing_statuses')) {
        return response(page([{ public_id: 'EB-C1' }]));
      }
      // Page-level failures still isolate the stream; row-level failures are skipped.
      if (path.endsWith('/properties/EB-C1')) return response(property);
      return new Response('{}', { status: 500 });
    });
    const poller = createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl });

    await poller.pollOnce(Date.now());

    const connection = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    const cursor = JSON.parse(connection?.cursor ?? '{}') as Record<string, Record<string, unknown>>;
    // The failing streams keep their slot and carry the error; the healthy ones still advance.
    expect(Object.keys(cursor).sort()).toEqual(['contact_requests', 'contacts', 'properties', 'statuses']);
    expect(cursor.properties).toHaveProperty('since');
    expect(cursor.contacts?.last_error).toBeDefined();
    expect(cursor.contacts?.last_error_at).toBeDefined();
    // One accepted property detail, plus the statuses row its own stream skipped.
    const records = await db.select().from(schema.inboundRecords);
    expect(records.map((row) => row.status).sort()).toEqual(['blocked', 'received']);
  });

  it('drops the stored stream error after a successful pass', async () => {
    const db = await createTestDb();
    const connectionId = await seed(db);
    const failing = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/properties')) return response(page([property]));
      if (path.endsWith('/properties/EB-C1')) return response(property);
      return new Response('{}', { status: 500 });
    });
    await createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl: failing })
      .pollOnce(Date.now());

    const leased = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    if (!leased?.leaseOwner) throw new Error('test lease missing');
    await executeCommand(db, 'connection.release_lease', {
      connection_id: connectionId,
      owner: leased.leaseOwner,
    }, {
      accountId: ACCOUNT,
      actor: { type: 'system', id: 'test' },
      correlationId: 'easybroker_test',
    });

    await createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl: fakeFetch() })
      .pollOnce(Date.now() + 3_700_000);

    const connection = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    const cursor = JSON.parse(connection?.cursor ?? '{}') as Record<string, Record<string, unknown>>;
    expect(cursor.contacts).not.toHaveProperty('last_error');
    expect(cursor.contact_requests).not.toHaveProperty('last_error_at');
  });

  it('skips a bad detail row and still ingests the next row and commits the cursor', async () => {
    const db = await createTestDb();
    const connectionId = await seed(db);
    const goodProperty = { ...property, public_id: 'EB-GOOD' };
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (path.endsWith('/properties') && !url.searchParams.has('page')) {
        return response(page([{ public_id: 'EB-BAD' }, { public_id: 'EB-GOOD' }]));
      }
      if (path.endsWith('/properties/EB-BAD')) {
        return new Response('{}', { status: 404 });
      }
      if (path.endsWith('/properties/EB-GOOD')) return response(goodProperty);
      return fakeFetch()(input);
    });
    const logs: string[] = [];
    const poller = createEasyBrokerPoller({
      db, secretsKey: SECRETS_KEY, fetchImpl,
      log: (line) => { logs.push(line); },
    });

    await poller.pollOnce(Date.now());

    const records = await db.select().from(schema.inboundRecords);
    const properties = await db.select().from(schema.properties);
    const connection = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    const cursor = JSON.parse(connection?.cursor ?? '{}') as Record<string, { since?: string; page?: string }>;
    const skipped = logs.map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.event === 'easybroker.row_skipped');

    const accepted = records.filter((row) => row.status !== 'blocked');
    const blocked = records.filter((row) => row.status === 'blocked');
    expect(properties).toHaveLength(0);
    expect(accepted).toHaveLength(4);
    expect(accepted.map((row) => (row.payload as { property?: { public_id?: string } }).property?.public_id))
      .toContain('EB-GOOD');
    expect(JSON.stringify(accepted)).not.toContain('EB-BAD');
    // The skipped row is persisted so the panel can show the failure.
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({
      source: 'easybroker',
      status: 'blocked',
      blockedPhase: 'transform',
      reason: 'easybroker status 404',
      dedupKey: 'easybroker:skip:properties:EB-BAD',
    });
    expect(cursor.properties).toHaveProperty('since');
    expect(cursor.properties).not.toHaveProperty('page');
    expect(skipped).toEqual([expect.objectContaining({
      stream: 'properties', row_id: 'EB-BAD',
    })]);
    expect(JSON.stringify(skipped)).not.toContain(API_KEY);
  });

  it('retries a transient detail failure on the next poll instead of blocking the row', async () => {
    const db = await createTestDb();
    const connectionId = await seed(db);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/properties')) return response(page([property]));
      if (path.endsWith('/listing_statuses')) {
        return response(page([{ public_id: 'EB-C1', status: 'published', updated_at: '2026-01-01T02:00:00Z' }]));
      }
      // Network failure: retryable, so the row must stay in the poll window.
      if (path.endsWith('/properties/EB-C1')) throw new Error('connection reset');
      if (path.endsWith('/contacts')) return response(page([{ id: 101 }]));
      if (path.endsWith('/contacts/101')) return response(contact);
      if (path.endsWith('/contact_requests')) return response(page([request]));
      throw new Error(`unexpected fetch: ${path}`);
    });
    await createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl })
      .pollOnce(Date.now());

    // A transient failure never becomes a blocked row: a skip payload cannot be replayed.
    const records = await db.select().from(schema.inboundRecords);
    expect(records.filter((row) => row.status === 'blocked')).toHaveLength(0);
    expect(records.some((row) => row.dedupKey.startsWith('easybroker:skip:properties'))).toBe(false);
    const connection = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    const cursor = JSON.parse(connection?.cursor ?? '{}') as Record<string, Record<string, unknown>>;
    expect(cursor.properties?.last_error).toBeDefined();
    // The watermark holds, so the next poll rescans the page that failed.
    expect(cursor.properties).not.toHaveProperty('since');
  });

  it('slims an unfinished scan back to its own start, never past it', async () => {
    const db = await createTestDb();
    const pad = 'p'.repeat(1900);
    const connectionId = await seed(db, JSON.stringify({
      statuses: {
        page: `https://api.easybroker.com/v1/listing_statuses?page=2&pad=${pad}`,
        scanSince: 'SCAN-START',
        completed: 'SCAN-COMPLETE',
      },
    }));

    const fetchImpl = vi.fn(async () => new Response('{}', { status: 500 }));
    await createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl })
      .pollOnce(Date.now());

    const connection = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    const cursor = JSON.parse(connection?.cursor ?? '{}') as Record<string, Record<string, unknown>>;
    // Over the storage bound the cursor is slimmed: an unfinished scan restarts from its
    // own start, so no unprocessed row is skipped.
    expect(cursor.statuses).toMatchObject({ since: 'SCAN-START' });
    // The failure stays visible: slimming may drop page links, never the stored error.
    expect(cursor.statuses?.last_error).toBe('easybroker status 500');
    expect(typeof cursor.statuses?.last_error_at).toBe('string');
  });

  it('fails the stream when a skipped row cannot be stored instead of advancing the cursor', async () => {
    const db = await createTestDb();
    const connectionId = await seed(db);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/properties')) return response(page([{ public_id: 'EB-BAD' }]));
      if (path.endsWith('/properties/EB-BAD')) return new Response('{}', { status: 404 });
      return response(page([]));
    });
    const handlers = {
      ...createDefaultHandlers({ secretsKey: SECRETS_KEY }),
      'inbound.skip': async () => { throw new Error('skip write failed'); },
    };
    await createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl, handlers })
      .pollOnce(Date.now());

    expect(await db.select().from(schema.inboundRecords)).toHaveLength(0);
    const connection = (await db.select().from(schema.connections))
      .find((row) => row.id === connectionId);
    const cursor = JSON.parse(connection?.cursor ?? '{}') as Record<string, Record<string, unknown>>;
    // The failure is stored, and the watermark holds so the page is rescanned.
    expect(cursor.properties?.last_error).toBe('skip write failed');
    expect(cursor.properties).not.toHaveProperty('since');
  });

  it('hashes an id-less row independently of its key order', async () => {
    const db = await createTestDb();
    await seed(db);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/contacts')) {
        return response(page([
          { name: 'Ana', email: 'ana@example.com' },
          { email: 'ana@example.com', name: 'Ana' },
        ]));
      }
      return response(page([]));
    });
    await createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl })
      .pollOnce(Date.now());

    // Same row, reordered keys: one blocked record updated in place, never two records.
    const blocked = (await db.select().from(schema.inboundRecords))
      .filter((row) => row.status === 'blocked');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]?.attempts).toBe(1);
  });

  it('blocks a contact request whose id cannot fit the dedup key and keeps the next row', async () => {
    const db = await createTestDb();
    await seed(db);
    const longId = 'x'.repeat(200);
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/contacts')) return response(page([{ id: 101 }]));
      if (path.endsWith('/contacts/101')) return response(contact);
      if (path.endsWith('/contact_requests')) {
        return response(page([{ ...request, id: longId }, request]));
      }
      return response(page([]));
    });
    await createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl })
      .pollOnce(Date.now());

    const records = await db.select().from(schema.inboundRecords);
    const blocked = records.filter((row) => row.status === 'blocked');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ reason: 'invalid_row' });
    expect(records.some((row) => row.dedupKey === 'easybroker:contact_request:501')).toBe(true);
  });

  it('disables the connection on an invalid key', async () => {
    const db = await createTestDb();
    const connectionId = await seed(db);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid' }), { status: 401 }));
    const poller = createEasyBrokerPoller({ db, secretsKey: SECRETS_KEY, fetchImpl });

    await poller.pollOnce(Date.now());

    const row = (await db.select().from(schema.connections))
      .find((item) => item.id === connectionId);
    expect(row?.status).toBe('disabled');
  });
});
