import { eq } from 'drizzle-orm';
import {
  EventEnvelope,
  events,
  isInternalEvent,
  webhookDeliveryRequestedV1,
  type EventType,
} from '@temari/contracts';
import { executeCommand, newId, type CommandContext, type Db, type SecretKey } from '@temari/core';
import { createTestAccount, createTestDb, encryptSecret, schema } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubscribers } from './subscribers.ts';

let accountId = '018f0000-0000-7000-8000-00000000000a';
let otherAccountId = '018f0000-0000-7000-8000-00000000000b';
const secretsKey: SecretKey = `${'a'.repeat(43)}=`;
const webhookSecret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;

const leadEnvelope = EventEnvelope.parse({
  specversion: '1.0',
  id: newId(),
  type: 'temari.lead.ingested.v1',
  source: `temari/accounts/${accountId}`,
  subject: `lead/${newId()}`,
  time: '2026-12-04T00:00:00.000Z',
  data: { lead_id: newId(), source: 'api' },
  temariactor: { type: 'system', id: 'worker' },
  temaricorrelation: 'cmd_test',
});

function context(account: string): CommandContext {
  return {
    accountId: account,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'cmd_test',
    scopes: ['connections:write' as const],
  };
}

const csvPayload = (secret?: string) => ({
  row_index: 1,
  target: 'lead',
  values: {
    name: 'Ana',
    contacts: { phone: '55 1234 5678' },
    ...(secret ? { note: secret } : {}),
  },
});

async function seedCsvInbound(
  db: Db,
  payload: unknown = csvPayload(),
): Promise<{ connectionId: string; inboundRecordId: string }> {
  accountId = (await createTestAccount(db, { name: 'Test broker' })).accountId;
  otherAccountId = (await createTestAccount(db, { name: 'Other broker' })).accountId;
  const connection = await executeCommand(
    db,
    'connection.create',
    { source: 'csv', name: 'Test CSV' },
    context(accountId),
  ) as { connection_id: string; secret: string };
  const inboundRecordId = newId();
  await db.insert(schema.inboundRecords).values({
    id: inboundRecordId,
    accountId,
    connectionId: connection.connection_id,
    source: 'csv',
    dedupKey: inboundRecordId,
    payload,
    status: 'received',
  });
  return { connectionId: connection.connection_id, inboundRecordId };
}

function receivedEnvelope(
  connectionId: string,
  inboundRecordId: string,
  sourceAccount = accountId,
) {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type: 'temari.inbound.received.v1',
    source: `temari/accounts/${sourceAccount}`,
    subject: `inbound_record/${inboundRecordId}`,
    time: '2026-12-03T00:00:00.000Z',
    data: { inbound_record_id: inboundRecordId, connection_id: connectionId, source: 'csv' },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
}

function transformedEnvelope(
  connectionId: string,
  inboundRecordId: string,
  sourceAccount = accountId,
) {
  return EventEnvelope.parse({
    ...receivedEnvelope(connectionId, inboundRecordId, sourceAccount),
    id: newId(),
    type: 'temari.inbound.transformed.v1',
  });
}

async function seedWebhookSubscription(
  db: Db,
  eventTypes: string[] = ['temari.lead.ingested.v1'],
): Promise<void> {
  accountId = (await createTestAccount(db, { name: 'Test broker' })).accountId;
  await db.insert(schema.webhookSubscriptions).values({
    id: newId(),
    accountId,
    url: 'https://hooks.example.com/hook',
    eventTypes,
    secretCiphertext: encryptSecret(webhookSecret, secretsKey),
    status: 'active',
    createdBy: 'test',
  });
}

describe('createSubscribers', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('transforms then loads a received CSV event', async () => {
    const { connectionId, inboundRecordId } = await seedCsvInbound(db);
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    const load = subscribers['temari.inbound.transformed.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    let [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'transformed', leadId: null });
    expect(record?.transformed).toMatchObject({
      name: 'Ana',
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'csv',
    });
    expect(await db.select().from(schema.leads)).toEqual([]);

    await load?.(transformedEnvelope(connectionId, inboundRecordId));
    [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'loaded', leadId: expect.any(String) });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.lead.ingested.v1');
  });

  it('scopes the record read to the account in the event source', async () => {
    const { connectionId, inboundRecordId } = await seedCsvInbound(db);
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];

    await expect(received?.(receivedEnvelope(connectionId, inboundRecordId, otherAccountId)))
      .rejects.toThrow('inbound record not found');

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'received' });
    expect(await db.select().from(schema.leads)).toEqual([]);
  });

  it('never logs the raw payload while mapping', async () => {
    const secret = 'raw-payload-must-not-be-logged-4242';
    const { connectionId, inboundRecordId } = await seedCsvInbound(db, csvPayload(secret));
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined));
    try {
      await received?.(receivedEnvelope(connectionId, inboundRecordId));
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }

    const logged = spies.flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call)))
      .join(' ');
    expect(logged).not.toContain(secret);
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'transformed' });
  });

  it('blocks a record when the mapper throws', async () => {
    const { connectionId, inboundRecordId } = await seedCsvInbound(db, {});
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'blocked', blockedPhase: 'transform' });
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.inbound.blocked.v1');
    expect(events.find((row) => row.type === 'temari.inbound.blocked.v1')?.envelope.data)
      .toMatchObject({ phase: 'transform' });
  });

  it('skips a redelivered event after the record was handled', async () => {
    const { connectionId, inboundRecordId } = await seedCsvInbound(db);
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    await executeCommand(db, 'inbound.transform', {
      inbound_record_id: inboundRecordId,
      error: 'already handled',
    }, { ...context(accountId), actor: { type: 'system', id: 'worker' } });
    const eventsBefore = await db.select().from(schema.outbox);

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'blocked', reason: 'already handled' });
    expect(await db.select().from(schema.outbox)).toHaveLength(eventsBefore.length);
  });

  it('blocks at load when the transformed lead has no valid contact', async () => {
    const { connectionId, inboundRecordId } = await seedCsvInbound(db, {
      row_index: 1,
      target: 'lead',
      values: { name: 'Ana', contacts: { phone: 'not-a-phone' } },
    });
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    const load = subscribers['temari.inbound.transformed.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    await load?.(transformedEnvelope(connectionId, inboundRecordId));

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({
      status: 'blocked', reason: 'no valid contact', blockedPhase: 'load',
    });
    expect(await db.select().from(schema.leads)).toEqual([]);
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.inbound.blocked.v1');
    expect(events.find((row) => row.type === 'temari.inbound.blocked.v1')?.envelope.data)
      .toMatchObject({ phase: 'load' });
  });

  it('replays a load block without re-mapping the record', async () => {
    const { connectionId, inboundRecordId } = await seedCsvInbound(db, {
      row_index: 1,
      target: 'lead',
      values: { name: 'Ana', contacts: { phone: 'not-a-phone' } },
    });
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    const load = subscribers['temari.inbound.transformed.v1']?.[0];
    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    await load?.(transformedEnvelope(connectionId, inboundRecordId));
    await db.update(schema.outbox).set({ status: 'done', processedAt: new Date() });
    await db.update(schema.inboundRecords).set({
      transformed: { contacts: [{ kind: 'email', value: 'ana@example.com' }], source: 'csv' },
    }).where(eq(schema.inboundRecords.id, inboundRecordId));

    expect(await executeCommand(db, 'inbound.replay', {
      inbound_record_id: inboundRecordId,
    }, context(accountId))).toEqual({ status: 'transformed' });
    await load?.(transformedEnvelope(connectionId, inboundRecordId));

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'loaded', leadId: expect.any(String) });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
  });

  it('replays a transform block through the CSV mapper', async () => {
    const { connectionId, inboundRecordId } = await seedCsvInbound(db, {});
    const subscribers = createSubscribers({ db });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    const load = subscribers['temari.inbound.transformed.v1']?.[0];
    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    expect((await db.select().from(schema.inboundRecords))[0])
      .toMatchObject({ status: 'blocked', blockedPhase: 'transform' });
    await db.update(schema.inboundRecords)
      .set({ payload: csvPayload() })
      .where(eq(schema.inboundRecords.id, inboundRecordId));

    expect(await executeCommand(db, 'inbound.replay', {
      inbound_record_id: inboundRecordId,
    }, context(accountId))).toEqual({ status: 'received' });
    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    expect((await db.select().from(schema.inboundRecords))[0]?.status).toBe('transformed');
    await load?.(transformedEnvelope(connectionId, inboundRecordId));

    expect((await db.select().from(schema.inboundRecords))[0]?.status).toBe('loaded');
    expect(await db.select().from(schema.leads)).toHaveLength(1);
  });

  describe('webhook fan-out', () => {
    it('runs before the assistant subscriber for a public event', async () => {
      await seedWebhookSubscription(db, ['temari.message.received.v1']);
      const messageEnvelope = EventEnvelope.parse({
        specversion: '1.0',
        id: newId(),
        type: 'temari.message.received.v1',
        source: `temari/accounts/${accountId}`,
        subject: `lead/${newId()}`,
        time: '2026-12-04T00:00:00.000Z',
        data: {
          lead_id: newId(),
          conversation_id: newId(),
          message_id: newId(),
          attachments: [],
          ref_source: null,
          ref_id: null,
        },
        temariactor: { type: 'system', id: 'worker' },
        temaricorrelation: 'cmd_test',
      });
      const handlers = createSubscribers({
        db,
        assistant: { model: {} as never, modelId: 'test-model' },
      })['temari.message.received.v1'] ?? [];
      expect(new Set(handlers).size).toBe(3);

      await handlers[0]!(messageEnvelope);
      await handlers.at(-1)!(messageEnvelope);
      const types = (await db.select().from(schema.outbox))
        .map((row) => row.type)
        .filter((type) => type === 'temari.webhook.delivery_requested.v1');
      expect(types).toHaveLength(1);
    });

    it('fans out a whatsapp delivery request to its subscribed webhook', async () => {
      await seedWebhookSubscription(db, ['temari.message.delivery_requested.v1']);
      const leadId = newId();
      const reply = EventEnvelope.parse({
        specversion: '1.0',
        id: newId(),
        type: 'temari.message.delivery_requested.v1',
        source: `temari/accounts/${accountId}`,
        subject: `lead/${leadId}`,
        time: '2026-12-04T00:00:00.000Z',
        data: {
          lead_id: leadId,
          conversation_id: newId(),
          message_id: newId(),
          channel: 'chat', service: 'whatsapp',
          body: 'Hola, te ayudo',
          ref_source: null,
          ref_id: null,
          address: '+525512345678',
          transport_ref: 'host-thread-1',
          attachments: [],
          category: null,
          activity_id: null,
        },
        temariactor: { type: 'system', id: 'worker' },
        temaricorrelation: 'cmd_test',
      });
      const fanout = createSubscribers({
        db,
      })['temari.message.delivery_requested.v1']?.[0];
      expect(fanout).toBeDefined();

      await fanout?.(reply);

      const rows = (await db.select().from(schema.outbox))
        .filter((row) => row.type === webhookDeliveryRequestedV1.type);
      expect(rows).toHaveLength(1);
      expect(webhookDeliveryRequestedV1.data.parse(rows[0]!.envelope.data).event).toEqual(reply);
    });

    it('writes no outbox or idempotency row when no subscription matches', async () => {
      const fanout = createSubscribers({
        db,
      })['temari.lead.ingested.v1']?.[0];

      await fanout?.(leadEnvelope);

      expect(await db.select().from(schema.outbox)).toEqual([]);
      expect(await db.select().from(schema.idempotencyKeys)).toEqual([]);
    });

    it('is never registered for internal events', () => {
      const subs = createSubscribers({ db });
      const fanout = subs['temari.lead.ingested.v1']?.[0];
      expect(fanout).toBeDefined();
      expect(subs['temari.webhook.delivery_requested.v1']).toHaveLength(1);
      const internalTypes = (Object.keys(events) as EventType[])
        .filter((type) => isInternalEvent(type));
      expect(internalTypes.length).toBeGreaterThanOrEqual(4);
      for (const type of internalTypes) {
        expect(subs[type] ?? []).not.toContain(fanout);
      }
    });
  });
});
