import { createFakeSenders, RetryableError } from '@temari/adapters';
import { executeCommand, newId, type Db } from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drainOnce } from './drain.ts';
import { createMappers } from './mappers.ts';
import { createSubscribers } from './subscribers.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';
const phone = '+525512345678';
const systemCtx = () => ({
  accountId,
  actor: { type: 'system' as const, id: 'test' },
  correlationId: 'test',
  scopes: ['leads:write' as const, 'leads:read' as const],
});

async function seedQueuedWhatsappReply(db: Db): Promise<{ messageId: string; connectionId: string }> {
  await db.insert(schema.accounts).values({
    id: accountId,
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
    transport_message_id: 'wamid_1',
  }, systemCtx());
  // A human reply on the channel the session was opened on.
  const reply = await executeCommand(db, 'message.reply', {
    lead_id: leadId,
    body: 'Hola, te ayudo',
  }, { ...systemCtx(), actor: { type: 'api_key', id: 'test_key' } }) as { message_id: string };
  return { messageId: reply.message_id, connectionId };
}

async function messageRow(db: Db, messageId: string) {
  const rows = await db.select().from(schema.messages);
  return rows.find((row) => row.id === messageId);
}

async function outboxRows(db: Db) {
  return db.select().from(schema.outbox);
}

describe('outbound channel delivery', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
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
      transportMessageId: `test-whatsapp-${messageId}`,
    });
    const rows = await outboxRows(db);
    const requested = rows.find((row) => row.type === 'temari.message.outbound_requested.v1');
    expect(requested).toMatchObject({ status: 'done', lane: `send:${connectionId}` });
    expect(rows.map((row) => row.type)).toContain('temari.message.sent.v1');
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
