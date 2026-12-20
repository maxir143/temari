import { RetryableError } from '@temari/adapters';
import {
  EventEnvelope,
  events,
  isInternalEvent,
  type EventType,
} from '@temari/contracts';
import { drainOnce } from './drain.ts';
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

async function seedWebhookSubscription(
  db: Db,
  eventTypes: string[] = ['temari.lead.ingested.v1'],
): Promise<void> {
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
    eventTypes,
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

  it('logs the OTP code and expiry to data.email for the log channel', async () => {
    const send = vi.fn(async (_mail: Mail) => undefined);
    const subscribers = createSubscribers({ db, mailer: { send }, mappers: createMappers() });
    const handlers = subscribers['temari.auth.otp_requested.v1'] ?? [];
    expect(handlers.length).toBeGreaterThan(0);
    const otp = handlers.at(-1);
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

  it('skips the log mailer and fans out an account-scoped OTP with an active subscription', async () => {
    await seedWebhookSubscription(db, ['temari.auth.otp_requested.v1']);
    const send = vi.fn(async (_mail: Mail) => undefined);
    const subscribers = createSubscribers({ db, mailer: { send }, mappers: createMappers() });
    const scoped = EventEnvelope.parse({
      ...envelope,
      source: `temari/accounts/${accountId}`,
    });

    for (const handler of subscribers['temari.auth.otp_requested.v1'] ?? []) await handler(scoped);

    expect(send).not.toHaveBeenCalled();
    const types = (await db.select().from(schema.outbox)).map((row) => row.type);
    expect(types).toContain('temari.webhook.delivery_requested.v1');
  });

  it('falls back to the log mailer when an account-scoped OTP has no active subscription', async () => {
    await seedWebhookSubscription(db, ['temari.auth.otp_requested.v1']);
    await db.update(schema.webhookSubscriptions).set({ status: 'disabled' });
    const send = vi.fn(async (_mail: Mail) => undefined);
    const subscribers = createSubscribers({ db, mailer: { send }, mappers: createMappers() });
    const scoped = EventEnvelope.parse({
      ...envelope,
      source: `temari/accounts/${accountId}`,
    });

    for (const handler of subscribers['temari.auth.otp_requested.v1'] ?? []) await handler(scoped);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].to).toBe('kevin60@hotmail.com');
  });

  it('transforms then loads a received event with a fake mapper', async () => {
    const { connectionId, inboundRecordId } = await seedInbound(db);
    const lead = {
      contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
      source: 'api' as const,
    };
    const mapper = vi.fn(async () => lead);
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    const load = subscribers['temari.inbound.transformed.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));

    expect(mapper).toHaveBeenCalledWith(
      { form_id: 'lead-form' },
      { id: connectionId, accountId },
    );
    let [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'transformed', leadId: null });
    expect(record?.transformed).toMatchObject(lead);
    expect(await db.select().from(schema.leads)).toEqual([]);

    await load?.(transformedEnvelope(connectionId, inboundRecordId));
    expect(mapper).toHaveBeenCalledTimes(1);
    [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'loaded', leadId: expect.any(String) });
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
    expect(record).toMatchObject({ status: 'transformed' });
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
    expect(record).toMatchObject({
      status: 'blocked', reason: 'x'.repeat(500), blockedPhase: 'transform',
    });
    const events = await db.select().from(schema.outbox);
    expect(events.map((row) => row.type)).toContain('temari.inbound.blocked.v1');
    expect(events.find((row) => row.type === 'temari.inbound.blocked.v1')?.envelope.data)
      .toMatchObject({ phase: 'transform' });
  });

  it('retries a retryable mapper error without blocking the record', async () => {
    await seedInbound(db);
    const mapper = vi.fn(async () => { throw new RetryableError('vendor unavailable'); });
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });

    expect(await drainOnce(db, subscribers)).toBeGreaterThan(0);

    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'received', reason: null, blockedPhase: null });
    const received = (await db.select().from(schema.outbox))
      .filter((row) => row.type === 'temari.inbound.received.v1');
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ status: 'queued', attempts: 1 });
    expect(mapper).toHaveBeenCalledTimes(1);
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
    await executeCommand(db, 'inbound.transform', {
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

  it('blocks at load when the transformed lead has no valid contact', async () => {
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
    const load = subscribers['temari.inbound.transformed.v1']?.[0];

    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    await load?.(transformedEnvelope(connectionId, inboundRecordId));

    expect(mapper).toHaveBeenCalledTimes(1);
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

  it('replays a load block without calling the mapper again', async () => {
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
    const load = subscribers['temari.inbound.transformed.v1']?.[0];
    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    await load?.(transformedEnvelope(connectionId, inboundRecordId));
    await db.update(schema.outbox).set({ status: 'done', processedAt: new Date() });
    // The mapping is fixed by editing the stored neutral lead, not by re-running the vendor.
    await db.update(schema.inboundRecords).set({
      transformed: { contacts: [{ kind: 'email', value: 'ana@example.com' }], source: 'api' },
    });

    expect(await executeCommand(db, 'inbound.replay', {
      inbound_record_id: inboundRecordId,
    }, { ...context(accountId), scopes: ['connections:write'] })).toEqual({ status: 'transformed' });
    await load?.(transformedEnvelope(connectionId, inboundRecordId));

    expect(mapper).toHaveBeenCalledTimes(1);
    const [record] = await db.select().from(schema.inboundRecords);
    expect(record).toMatchObject({ status: 'loaded', leadId: expect.any(String) });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
  });

  it('replays a transform block through the mapper', async () => {
    const { connectionId, inboundRecordId } = await seedInbound(db);
    const mapper = vi.fn()
      .mockRejectedValueOnce(new Error('mapping is broken'))
      .mockResolvedValueOnce({
        contacts: [{ kind: 'phone' as const, value: '55 1234 5678' }],
        source: 'api' as const,
        });
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: { ...createMappers(), api: mapper },
    });
    const received = subscribers['temari.inbound.received.v1']?.[0];
    const load = subscribers['temari.inbound.transformed.v1']?.[0];
    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    expect((await db.select().from(schema.inboundRecords))[0])
      .toMatchObject({ status: 'blocked', blockedPhase: 'transform' });
    await db.update(schema.outbox).set({ status: 'done', processedAt: new Date() });

    expect(await executeCommand(db, 'inbound.replay', {
      inbound_record_id: inboundRecordId,
    }, { ...context(accountId), scopes: ['connections:write'] })).toEqual({ status: 'received' });
    await received?.(receivedEnvelope(connectionId, inboundRecordId));
    expect((await db.select().from(schema.inboundRecords))[0]?.status).toBe('transformed');
    await load?.(transformedEnvelope(connectionId, inboundRecordId));

    expect(mapper).toHaveBeenCalledTimes(2);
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
          ref_source: null,
          ref_id: null,
        },
        temariactor: { type: 'system', id: 'worker' },
        temaricorrelation: 'cmd_test',
      });
      const handlers = createSubscribers({
        db,
        mailer: { send: vi.fn() },
        mappers: {},
        assistant: { model: {} as never, modelId: 'test-model' },
      })['temari.message.received.v1'] ?? [];
      expect(new Set(handlers).size).toBe(2);

      await handlers[0]!(messageEnvelope);
      await handlers.at(-1)!(messageEnvelope);
      const types = (await db.select().from(schema.outbox))
        .map((row) => row.type)
        .filter((type) => type === 'temari.webhook.delivery_requested.v1');
      expect(types).toHaveLength(1);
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
      expect(internalTypes.length).toBeGreaterThanOrEqual(4);
      for (const type of internalTypes) {
        expect(subs[type] ?? []).not.toContain(fanout);
      }
    });
  });
});
