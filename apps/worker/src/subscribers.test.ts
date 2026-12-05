import {
  EventEnvelope,
  events,
  isInternalEvent,
  type EventType,
} from '@temari/contracts';
import { executeCommand, newId, type CommandContext, type Db, type SecretKey } from '@temari/core';
import { encryptSecret, schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mail } from './email.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

const expiresAt = '2026-12-03T00:10:00.000Z';
const accountId = '018f0000-0000-7000-8000-00000000000a';
const otherAccountId = '018f0000-0000-7000-8000-00000000000b';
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

async function seedWebhookSubscription(db: Db): Promise<void> {
  await db.insert(schema.accounts).values({
    id: accountId,
    name: 'Test broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  await db.insert(schema.webhookSubscriptions).values({
    id: newId(),
    accountId,
    url: 'https://hooks.example.com/hook',
    eventTypes: ['temari.lead.ingested.v1'],
    secretCiphertext: encryptSecret(webhookSecret, secretsKey),
    status: 'active',
    createdBy: 'test',
  });
}

const envelope = EventEnvelope.parse({
  specversion: '1.0',
  id: 'evt_otp_test',
  type: 'temari.auth.otp_requested.v1',
  source: 'https://temari.local',
  subject: 'user/test',
  time: '2026-12-03T00:00:00.000Z',
  data: { email: 'kevin60@hotmail.com', code: '123456', expires_at: expiresAt },
  temariactor: { type: 'system', id: 'test_runner' },
  temaricorrelation: 'cmd_test',
});

function context(account: string | null): CommandContext {
  return {
    accountId: account,
    actor: account ? { type: 'api_key', id: 'test_key' } : { type: 'system', id: 'test_runner' },
    correlationId: 'cmd_test',
    ...(account ? { scopes: ['connections:write' as const] } : {}),
  };
}

async function seedInbound(
  db: Db,
  payload: unknown = { form_id: 'lead-form' },
): Promise<{ connectionId: string; inboundRecordId: string }> {
  await db.insert(schema.accounts).values([
    { id: accountId, name: 'Test broker', country: 'MX', timezone: 'America/Mexico_City' },
    { id: otherAccountId, name: 'Other broker', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  const connection = await executeCommand(
    db,
    'connection.create',
    { source: 'api', name: 'Test API' },
    context(accountId),
  ) as { connection_id: string; secret: string };
  const accepted = await executeCommand(
    db,
    'inbound.accept',
    { connection_id: connection.connection_id, payload },
    { ...context(accountId), actor: { type: 'system', id: 'worker' } },
  ) as { inbound_record_id: string };
  return { connectionId: connection.connection_id, inboundRecordId: accepted.inbound_record_id };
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
    data: { inbound_record_id: inboundRecordId, connection_id: connectionId, source: 'api' },
    temariactor: { type: 'system', id: 'worker' },
    temaricorrelation: 'cmd_test',
  });
}

describe('createSubscribers', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('emails the OTP code and expiry to data.email', async () => {
    const send = vi.fn(async (_mail: Mail) => undefined);
    const subscribers = createSubscribers({ db, mailer: { send }, mappers: createMappers() });
    const otp = subscribers['temari.auth.otp_requested.v1']?.[0];
    expect(otp).toBeDefined();

    await otp?.(envelope);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      to: 'kevin60@hotmail.com',
      subject: 'Tu código de Temari / Your Temari code',
      text: expect.stringContaining('123456'),
      idempotencyKey: 'evt_otp_test',
    });
    expect(send.mock.calls[0]?.[0].text).toContain(expiresAt);
  });

  it('maps a received event with a fake mapper', async () => {
    const { connectionId, inboundRecordId } = await seedInbound(db);
    const mapper = vi.fn(async () => ({
      contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
      source: 'api' as const,
    }));
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });
    const received = subscribers['temari.inbound.received.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    expect(mapper).toHaveBeenCalledWith(
      { form_id: 'lead-form' },
      { id: connectionId, accountId },
    );
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'mapped', leadId: expect.any(String) });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.lead.ingested.v1');
  });

  it('scopes the record read to the account in the event source', async () => {
    const { connectionId, inboundRecordId } = await seedInbound(db);
    const mapper = vi.fn(async () => ({
      contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
      source: 'api' as const,
    }));
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });
    const received = subscribers['temari.inbound.received.v1']?.[0];

    await expect(received?.(receivedEnvelope(connectionId, inboundRecordId, otherAccountId)))
      .rejects.toThrow('inbound record not found');

    expect(mapper).not.toHaveBeenCalled();
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'received' });
    expect(await db.select().from(schema.leads)).toEqual([]);
  });

  it('never logs the raw payload while mapping', async () => {
    const secret = 'raw-payload-must-not-be-logged-4242';
    const { connectionId, inboundRecordId } = await seedInbound(db, { email: secret });
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: {
        ...createMappers(),
        api: async () => ({
          contacts: [{ kind: 'email' as const, value: 'ana@example.com' }],
          source: 'api' as const,
        }),
      },
    });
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
    expect(record).toMatchObject({ status: 'mapped' });
  });

  it('blocks a record when the mapper throws', async () => {
    const { connectionId, inboundRecordId } = await seedInbound(db);
    const mapper = vi.fn(async () => {
      throw new Error('x'.repeat(600));
    });
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });
    const received = subscribers['temari.inbound.received.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'blocked', reason: 'x'.repeat(500) });
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.inbound.blocked.v1');
  });

  it('skips a redelivered event after the record was handled', async () => {
    const { connectionId, inboundRecordId } = await seedInbound(db);
    const mapper = vi.fn(async () => ({
      contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
      source: 'api' as const,
    }));
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    await executeCommand(db, 'inbound.map', {
      inbound_record_id: inboundRecordId,
      error: 'already handled',
    }, { ...context(accountId), actor: { type: 'system', id: 'worker' } });
    const eventsBefore = await db.select().from(schema.outbox);

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    expect(mapper).not.toHaveBeenCalled();
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'blocked', reason: 'already handled' });
    expect(await db.select().from(schema.outbox)).toHaveLength(eventsBefore.length);
  });

  it('blocks a record when the mapped lead has no valid contact', async () => {
    const { connectionId, inboundRecordId } = await seedInbound(db);
    const mapper = vi.fn(async () => ({
      contacts: [{ kind: 'phone' as const, value: 'not-a-phone' }],
      source: 'api' as const,
    }));
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });
    const received = subscribers['temari.inbound.received.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    expect(mapper).toHaveBeenCalledTimes(1);
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'blocked', reason: 'no valid contact' });
    expect(await db.select().from(schema.leads)).toEqual([]);
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.inbound.blocked.v1');
  });

  describe('webhook fan-out', () => {
    it('runs before the assistant subscriber for a public event', async () => {
      await seedWebhookSubscription(db);
      const handlers = createSubscribers({
        db,
        mailer: { send: vi.fn() },
        mappers: {},
        assistant: { model: {} as never, modelId: 'test-model' },
      })['temari.lead.ingested.v1'] ?? [];
      expect(handlers.length).toBeGreaterThanOrEqual(2);

      await handlers[0]!(leadEnvelope);
      expect((await db.select().from(schema.outbox)).map((row) => row.type)).toEqual([
        'temari.webhook.delivery_requested.v1',
      ]);
      await handlers.at(-1)!(leadEnvelope);
      expect(await db.select().from(schema.outbox)).toHaveLength(1);
    });

    it('writes no outbox or idempotency row when no subscription matches', async () => {
      const fanout = createSubscribers({
        db, mailer: { send: vi.fn() }, mappers: {},
      })['temari.lead.ingested.v1']?.[0];

      await fanout?.(leadEnvelope);

      expect(await db.select().from(schema.outbox)).toEqual([]);
      expect(await db.select().from(schema.idempotencyKeys)).toEqual([]);
    });

    it('is never registered for internal events', () => {
      const subs = createSubscribers({ db, mailer: { send: vi.fn() }, mappers: {} });
      const fanout = subs['temari.lead.ingested.v1']?.[0];
      expect(fanout).toBeDefined();
      expect(subs['temari.webhook.delivery_requested.v1']).toHaveLength(1);
      const internalTypes = (Object.keys(events) as EventType[])
        .filter((type) => isInternalEvent(type));
      expect(internalTypes.length).toBeGreaterThanOrEqual(5);
      for (const type of internalTypes) {
        expect(subs[type] ?? []).not.toContain(fanout);
      }
    });
  });
});
