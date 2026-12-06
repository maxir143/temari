import { readFileSync } from 'node:fs';
import { RetryableError } from '@temari/adapters';
import { EventEnvelope } from '@temari/contracts';
import { executeCommand, newId, type CommandContext, type Db } from '@temari/core';
import { encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drainOnce } from './drain.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

const ACCOUNT_ID = '018f0000-0000-7000-8000-00000000000a';
const CSV_NAME = 'Marta Escobar Griego';
const CSV_EMAIL = 'Yamileth.CarreroCarreon@nearbpo.com';
const SECRETS_KEY = Buffer.from(`${'a'.repeat(43)}=`, 'base64');
const PAGE_TOKEN = 'page-token-secret';

const fixture = readFileSync(
  new URL('../../../packages/adapters/src/meta-lead-ads/fixtures/lead.json', import.meta.url),
  'utf8',
);
const webhookFixture = JSON.parse(readFileSync(
  new URL('../../../packages/adapters/src/meta-lead-ads/fixtures/webhook.json', import.meta.url),
  'utf8',
)) as { entry: { changes: { value: unknown }[] }[] };
const payload = webhookFixture.entry[0]?.changes[0]?.value;

function context(): CommandContext {
  return {
    accountId: ACCOUNT_ID,
    actor: { type: 'integration', id: 'meta-oauth' },
    correlationId: 'cmd_test',
  };
}

async function seed(db: Db) {
  await db.insert(schema.accounts).values({
    id: ACCOUNT_ID,
    name: 'Test broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  const linked = await executeCommand(db, 'connection.link_meta_page', {
    page_id: 'page-123',
    page_name: 'Test page',
    credentials: encryptSecret(PAGE_TOKEN, SECRETS_KEY),
  }, context()) as { connection_id: string };
  const accepted = await executeCommand(db, 'inbound.accept', {
    connection_id: linked.connection_id,
    payload,
    dedup_key: '444',
  }, context()) as { inbound_record_id: string };
  return { connectionId: linked.connection_id, inboundRecordId: accepted.inbound_record_id };
}

function receivedEnvelope(connectionId: string, inboundRecordId: string) {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.inbound.received.v1',
    source: `temari/accounts/${ACCOUNT_ID}`,
    subject: `inbound_record/${inboundRecordId}`,
    time: '2026-12-03T00:00:00.000Z',
    data: {
      inbound_record_id: inboundRecordId,
      connection_id: connectionId,
      source: 'meta_lead_ads',
    },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
}

function subscribers(db: Db, fetchImpl: typeof fetch) {
  return createSubscribers({
    db,
    mailer: { send: vi.fn() },
    mappers: createMappers({ db, secretsKey: SECRETS_KEY, fetchImpl }),
    secretsKey: SECRETS_KEY,
    fetchImpl,
  });
}

function subscriber(db: Db, fetchImpl: typeof fetch) {
  return subscribers(db, fetchImpl)['temari.inbound.received.v1']?.[0];
}

function loadSubscriber(db: Db, fetchImpl: typeof fetch) {
  return subscribers(db, fetchImpl)['temari.inbound.transformed.v1']?.[0];
}

function respond(body: string, status: number): typeof fetch {
  return (async () => new Response(body, { status })) as unknown as typeof fetch;
}

describe('meta lead ads worker mapping', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('fetches and maps a lead from the encrypted page token', async () => {
    const { connectionId, inboundRecordId } = await seed(db);
    const fetchImpl = respond(fixture, 200);

    await subscriber(db, fetchImpl)?.(receivedEnvelope(connectionId, inboundRecordId));
    await loadSubscriber(db, fetchImpl)?.(
      EventEnvelope.parse({
        ...receivedEnvelope(connectionId, inboundRecordId),
        id: newId(),
        type: 'temari.inbound.transformed.v1',
      }),
    );

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'loaded', leadId: expect.any(String) });
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.name).toBe('Ana López');
    const [contact] = await db.select().from(schema.leadContacts);
    expect(contact).toMatchObject({ kind: 'email', value: 'ana@example.com' });
    expect(await db.select().from(schema.outbox))
      .toContainEqual(expect.objectContaining({ type: 'temari.lead.ingested.v1' }));
  });

  it('rethrows a 5xx so the outbox retries and leaves the record received', async () => {
    const { connectionId, inboundRecordId } = await seed(db);

    await expect(subscriber(db, respond('{}', 500))?.(
      receivedEnvelope(connectionId, inboundRecordId),
    )).rejects.toBeInstanceOf(RetryableError);

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'received' });
    expect(await db.select().from(schema.leads)).toEqual([]);
  });

  it('keeps a Graph 500 record received on the final attempt until replay', async () => {
    const { inboundRecordId } = await seed(db);
    // Jump to the last attempt: the next failure must terminalize the outbox row.
    await db.update(schema.outbox).set({ attempts: 19 });

    expect(await drainOnce(db, {
      'temari.inbound.received.v1': [subscriber(db, respond('{}', 500))!],
    })).toBe(2);

    const events = await db.select().from(schema.outbox);
    expect(events.find((row) => row.type === 'temari.inbound.received.v1'))
      .toMatchObject({ status: 'failed', attempts: 20 });
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'received' });
    expect(await db.select().from(schema.leads)).toEqual([]);

    expect(await executeCommand(db, 'inbound.replay', {
      inbound_record_id: inboundRecordId,
    }, {
      accountId: ACCOUNT_ID,
      actor: { type: 'api_key', id: 'test_key' },
      correlationId: 'cmd_test',
      scopes: ['connections:write'],
    })).toEqual({ status: 'received' });
    expect((await db.select().from(schema.outbox)).filter(
      (row) => row.type === 'temari.inbound.received.v1' && row.status === 'queued',
    )).toHaveLength(1);

    const subs = subscribers(db, respond(fixture, 200));
    await drainOnce(db, {
      'temari.inbound.received.v1': subs['temari.inbound.received.v1'],
      'temari.inbound.transformed.v1': subs['temari.inbound.transformed.v1'],
    });
    await drainOnce(db, {
      'temari.inbound.received.v1': subs['temari.inbound.received.v1'],
      'temari.inbound.transformed.v1': subs['temari.inbound.transformed.v1'],
    });

    const [mapped] = await db.select().from(schema.inboundRecords);
    expect(mapped).toMatchObject({ status: 'loaded', leadId: expect.any(String) });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
    expect(await db.select().from(schema.outbox))
      .toContainEqual(expect.objectContaining({ type: 'temari.lead.ingested.v1' }));
  });

  it('blocks a 4xx without echoing the Graph message or token', async () => {
    const { connectionId, inboundRecordId } = await seed(db);
    const fetchImpl = respond(JSON.stringify({
      error: { message: `Invalid OAuth access token: ${PAGE_TOKEN}` },
    }), 400);

    await subscriber(db, fetchImpl)?.(receivedEnvelope(connectionId, inboundRecordId));

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({
      status: 'blocked',
      blockedPhase: 'transform',
      reason: expect.stringMatching(/^graph error 400/),
    });
    expect(await db.select().from(schema.leads)).toEqual([]);
    expect(await db.select().from(schema.outbox))
      .toContainEqual(expect.objectContaining({ type: 'temari.inbound.blocked.v1' }));
  });
});

describe('CSV mapping fixes through the worker', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('drains leads after a blocked import is retried with a corrected mapping', async () => {
    await db.insert(schema.accounts).values({
      id: ACCOUNT_ID,
      name: 'Test broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    const csv = `name,email,wrong\n${CSV_NAME},${CSV_EMAIL},\n`;
    const wrongMapping = { name: 'name', emails: ['wrong'], phones: [] };
    const fixedMapping = { name: 'name', emails: ['email'], phones: [] };
    const ctx: CommandContext = {
      accountId: ACCOUNT_ID,
      actor: { type: 'api_key', id: 'test_key' },
      correlationId: 'cmd_test',
      scopes: ['leads:write'],
    };
    const subs = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      secretsKey: SECRETS_KEY,
      fetchImpl: fetch,
    });
    const drainAll = async () => {
      for (let pass = 0; pass < 5; pass += 1) {
        if (await drainOnce(db, subs) === 0) break;
      }
    };

    expect(await executeCommand(db, 'lead.import_csv', { csv, mapping: wrongMapping }, ctx))
      .toEqual({ rows: 1, accepted: 1, duplicates: 0 });
    await drainAll();

    const blocked = await db.select().from(schema.inboundRecords);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ status: 'blocked', reason: 'no phone or email' });
    expect(await db.select().from(schema.leads)).toEqual([]);

    expect(await executeCommand(db, 'lead.import_csv', { csv, mapping: fixedMapping }, ctx))
      .toEqual({ rows: 1, accepted: 1, duplicates: 0 });
    await drainAll();

    expect(await db.select().from(schema.inboundRecords)).toHaveLength(2);
    expect(await db.select().from(schema.leads)).toHaveLength(1);
    const records = await db.select().from(schema.inboundRecords);
    expect(records.filter((row) => row.status === 'blocked')).toHaveLength(1);
    expect(records.filter((row) => row.status === 'loaded')).toHaveLength(1);
  });
});
