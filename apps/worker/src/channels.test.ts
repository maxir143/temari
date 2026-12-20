import { createFakeSenders, RetryableError, type SentMessage } from '@temari/adapters';
import { executeCommand, newId, type Db } from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drainOnce } from './drain.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

// The claim now carries the load, so a load failure is a throw from the claim: break it
// on demand to prove the message stays claimable for the outbox retry.
const claimOverride = vi.hoisted(() => ({ throwError: false }));

vi.mock('@temari/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@temari/core')>();
  return {
    ...actual,
    claimOutboundDelivery: async (
      ...args: Parameters<typeof actual.claimOutboundDelivery>
    ) => {
      if (claimOverride.throwError) throw new Error('load failed');
      return actual.claimOutboundDelivery(...args);
    },
  };
});

const accountId = '018f0000-0000-7000-8000-00000000000a';
const phone = '+525512345678';
const systemCtx = () => ({
  accountId,
  actor: { type: 'system' as const, id: 'test' },
  correlationId: 'test',
  scopes: ['leads:write' as const, 'leads:read' as const],
});

async function seedQueuedWhatsappReply(
  db: Db,
  actor: 'api_key' | 'assistant' = 'api_key',
): Promise<{ messageId: string; connectionId: string }> {
  await db.insert(schema.accounts).values({
    id: accountId,
    email: 'test-broker@example.test',
    name: 'Test broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  const leadId = newId();
  await db.insert(schema.leads).values({ id: leadId, accountId });
  await db.insert(schema.leadContacts).values({
    id: newId(),
    accountId,
    leadId,
    kind: 'phone',
    value: phone,
    isPrimary: true,
  });
  const connectionId = newId();
  await db.insert(schema.connections).values({
    id: connectionId,
    accountId,
    source: 'whatsapp',
    name: 'WhatsApp dev',
  });

  await executeCommand(db, 'message.receive', {
    lead_id: leadId,
    body: 'Hola',
    channel: 'whatsapp',
    connection_id: connectionId,
    ref_source: 'whatsapp',
    ref_id: 'wamid_1',
    lead_address: phone,
    transport_ref: 'wa_thread_1',
  }, systemCtx());
  // A reply on the channel the session was opened on, by a human or the assistant.
  const reply = await executeCommand(db, 'message.reply', {
    lead_id: leadId,
    body: 'Hola, te ayudo',
  }, {
    ...systemCtx(),
    actor: actor === 'assistant'
      ? { type: 'assistant', id: 'test_assistant' }
      : { type: 'api_key', id: 'test_key' },
  }) as { message_id: string };
  return { messageId: reply.message_id, connectionId };
}

async function messageRow(db: Db, messageId: string) {
  const rows = await db.select().from(schema.messages);
  return rows.find((row) => row.id === messageId);
}

async function outboxRows(db: Db) {
  return db.select().from(schema.outbox);
}

async function outboundRequestedRow(db: Db) {
  return (await outboxRows(db)).find((row) => row.type === 'temari.message.outbound_requested.v1');
}

describe('inbound channel mapper', () => {
  it('tags the neutral message with the channel as its ref source', async () => {
    const mapper = createMappers().whatsapp!;
    const neutral = await mapper(
      { from: phone, text: { body: 'Hola' }, id: 'wamid_1' },
      { id: newId(), accountId },
    );

    expect(neutral).toEqual({
      message: {
        channel: 'whatsapp',
        from_address: phone,
        body: 'Hola',
        ref_source: 'whatsapp',
        ref_id: 'wamid_1',
      },
    });
  });
});

describe('outbound channel delivery', () => {
  let db: Db;

  beforeEach(async () => {
    claimOverride.throwError = false;
    db = await createTestDb();
  });

  it('hands the sender the route captured when the reply queued', async () => {
    const { messageId, connectionId } = await seedQueuedWhatsappReply(db);
    const sent: SentMessage[] = [];
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: createFakeSenders(sent),
    });

    await drainOnce(db, subscribers);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      channel: 'whatsapp',
      conversation: {
        connectionId,
        leadAddress: phone,
        transportRef: 'wa_thread_1',
      },
      message: { id: messageId },
    });
  });

  it('does not call the sender when the lead opted out after the reply queued', async () => {
    const { messageId } = await seedQueuedWhatsappReply(db);
    await executeCommand(db, 'lead.opt_out', { lead_id: (await db.select().from(schema.leads))[0]!.id },
      { ...systemCtx(), actor: { type: 'api_key', id: 'test_user' } });
    const sent: SentMessage[] = [];
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: createFakeSenders(sent),
    });

    await drainOnce(db, subscribers);

    expect(sent).toEqual([]);
    // The opt-out cancelled it first and the claim must not revive it.
    expect(await messageRow(db, messageId)).toMatchObject({
      status: 'failed',
      error: 'lead opted out',
    });
  });

  it('records the delivery fallback when the sender gives no reason', async () => {
    const { messageId } = await seedQueuedWhatsappReply(db);
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: {
        ...createFakeSenders(),
        whatsapp: {
          async send() {
            throw new Error();
          },
        },
      },
    });

    await drainOnce(db, subscribers);

    expect(await messageRow(db, messageId)).toMatchObject({
      status: 'failed',
      error: 'delivery failed',
    });
  });

  it('drains an event queued before the route keys existed', async () => {
    const { messageId } = await seedQueuedWhatsappReply(db);
    const sent: SentMessage[] = [];
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: createFakeSenders(sent),
    });
    // Fixture: a row queued before routes were captured carries neither key.
    const row = (await outboundRequestedRow(db))!;
    const data = { ...(row.envelope.data as Record<string, unknown>) };
    delete data.address;
    delete data.transport_ref;

    const [subscriber] = subscribers['temari.message.outbound_requested.v1']!;
    await subscriber!({ ...row.envelope, data });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ conversation: { leadAddress: null, transportRef: null } });
    expect(await messageRow(db, messageId)).toMatchObject({ status: 'sent' });
  });

  it('sends a queued human reply while the opt-out request is pending', async () => {
    const { messageId, connectionId } = await seedQueuedWhatsappReply(db);
    const [lead] = await db.select().from(schema.leads);
    // The pending intent blocks the assistant, never a human answering the same lead.
    await executeCommand(db, 'message.receive', {
      lead_id: lead!.id,
      body: 'baja',
      channel: 'whatsapp',
      connection_id: connectionId,
      ref_source: 'whatsapp',
      ref_id: 'wamid_2',
      lead_address: phone,
      transport_ref: 'wa_thread_1',
    }, systemCtx());
    const sent: SentMessage[] = [];
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: createFakeSenders(sent),
    });

    await drainOnce(db, subscribers);

    expect(sent).toHaveLength(1);
    expect(await messageRow(db, messageId)).toMatchObject({ status: 'sent' });
  });

  it('fails a queued assistant reply whose opt-out request is still pending', async () => {
    const { messageId, connectionId } = await seedQueuedWhatsappReply(db, 'assistant');
    const [lead] = await db.select().from(schema.leads);
    // The lead asks to stop: the request is recorded but nobody has resolved it yet.
    await executeCommand(db, 'message.receive', {
      lead_id: lead!.id,
      body: 'baja',
      channel: 'whatsapp',
      connection_id: connectionId,
      ref_source: 'whatsapp',
      ref_id: 'wamid_2',
      lead_address: phone,
      transport_ref: 'wa_thread_1',
    }, systemCtx());

    const sent: SentMessage[] = [];
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: createFakeSenders(sent),
    });

    await drainOnce(db, subscribers);

    expect(sent).toEqual([]);
    expect(await messageRow(db, messageId)).toMatchObject({
      status: 'failed',
      error: 'lead opted out',
    });
    expect((await outboxRows(db)).map((row) => row.type)).toContain('temari.message.failed.v1');
  });

  it('keeps the message queued and retries the event when the claim throws', async () => {
    const { messageId } = await seedQueuedWhatsappReply(db);
    claimOverride.throwError = true;
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: createFakeSenders(),
    });

    await drainOnce(db, subscribers);

    // The claim transaction rolled back, so the retry finds the message claimable again
    // instead of stuck in `sending` with the event already done.
    expect(await messageRow(db, messageId)).toMatchObject({ status: 'queued' });
    expect(await outboundRequestedRow(db)).toMatchObject({
      status: 'queued',
      lastError: 'load failed',
    });
  });

  it('sends a queued whatsapp reply on the send lane and records its transport id', async () => {
    const { messageId, connectionId } = await seedQueuedWhatsappReply(db);
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: createFakeSenders(),
    });

    await drainOnce(db, subscribers);

    expect(await messageRow(db, messageId)).toMatchObject({
      status: 'sent',
      refSource: 'whatsapp',
      refId: `test-whatsapp-${messageId}`,
    });
    const rows = await outboxRows(db);
    const requested = rows.find((row) => row.type === 'temari.message.outbound_requested.v1');
    expect(requested).toMatchObject({ status: 'done', lane: `send:${connectionId}` });
    const sent = rows.find((row) => row.type === 'temari.message.sent.v1');
    expect(sent?.envelope.data).toMatchObject({
      ref_source: 'whatsapp',
      ref_id: `test-whatsapp-${messageId}`,
    });
  });

  it('leaves the message queued when the sender fails retryably', async () => {
    const { messageId } = await seedQueuedWhatsappReply(db);
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: {
        ...createFakeSenders(),
        whatsapp: {
          async send() {
            throw new RetryableError('upstream 503');
          },
        },
      },
    });

    await drainOnce(db, subscribers);

    expect(await messageRow(db, messageId)).toMatchObject({ status: 'queued' });
    const requested = (await outboxRows(db))
      .find((row) => row.type === 'temari.message.outbound_requested.v1');
    expect(requested).toMatchObject({ status: 'queued', lastError: 'upstream 503' });
  });

  it('fails the message when the sender rejects it outright', async () => {
    const { messageId } = await seedQueuedWhatsappReply(db);
    const subscribers = createSubscribers({
      db,
      mailer: { send: vi.fn() },
      mappers: createMappers(),
      senders: {
        ...createFakeSenders(),
        whatsapp: {
          async send() {
            throw new Error('recipient blocked');
          },
        },
      },
    });

    await drainOnce(db, subscribers);

    expect(await messageRow(db, messageId)).toMatchObject({
      status: 'failed',
      error: 'recipient blocked',
    });
    const rows = await outboxRows(db);
    expect(rows.map((row) => row.type)).toContain('temari.message.failed.v1');
    expect(rows.find((row) => row.type === 'temari.message.outbound_requested.v1'))
      .toMatchObject({ status: 'done' });
  });
});
