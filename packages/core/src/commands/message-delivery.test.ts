import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  context,
  freshDb,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { messages, outbox } from '../db/schema.ts';
import { executeCommand } from '../pipeline.ts';

async function stored(db: Db, messageId: string) {
  const [row] = await db.select().from(messages).where(eq(messages.id, messageId));
  return row;
}

async function eventTypes(db: Db): Promise<string[]> {
  const rows = await db.select({ type: outbox.type }).from(outbox);
  return rows.map((row) => row.type);
}

const delivery = (db: Db, input: {
  message_id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  transport_message_id?: string;
  error?: string;
}) => executeCommand(db, 'message.delivery', input, context(accountA, systemActor));

describe('message.reply on a channel session', () => {
  it('queues an external reply on the session channel instead of writing it as sent', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'whatsapp', connection_id: connectionId },
      context(accountA, userActor),
    );

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Te escribo por WhatsApp' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({
      channel: 'whatsapp',
      status: 'queued',
    });
    const rows = await db.select().from(outbox);
    const requested = rows.find((row) => row.type === 'temari.message.outbound_requested.v1');
    expect(requested?.lane).toBe(`send:${connectionId}`);
    expect(requested?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      channel: 'whatsapp',
      connection_id: connectionId,
    });
  });

  it('still writes an internal reply as sent', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    const reply = await executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Nota interna' },
      context(accountA, userActor),
    ) as { message_id: string };

    expect(await stored(db, reply.message_id)).toMatchObject({ channel: 'internal', status: 'sent' });
    expect(await eventTypes(db)).not.toContain('temari.message.outbound_requested.v1');
  });
});

describe('message.delivery', () => {
  async function queuedReply(db: Db) {
    const { leadId, connectionId } = await seedLead(db);
    await executeCommand(
      db,
      'message.receive',
      { lead_id: leadId, body: 'Hola', channel: 'whatsapp', connection_id: connectionId },
      context(accountA, userActor),
    );
    return executeCommand(
      db,
      'message.reply',
      { lead_id: leadId, body: 'Hola de vuelta' },
      context(accountA, userActor),
    ) as Promise<{ message_id: string }>;
  }

  it('advances a queued message on a sent receipt and emits the event', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);

    const result = await delivery(db, {
      message_id: reply.message_id,
      status: 'sent',
      transport_message_id: 'test-whatsapp-1',
    });

    expect(result).toEqual({ message_id: reply.message_id, status: 'sent' });
    expect(await stored(db, reply.message_id)).toMatchObject({
      status: 'sent',
      transportMessageId: 'test-whatsapp-1',
    });
    const sent = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.sent.v1'));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.envelope.data).toMatchObject({ message_id: reply.message_id, status: 'sent' });

    await delivery(db, { message_id: reply.message_id, status: 'delivered' });
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'delivered' });
    expect(await eventTypes(db)).toContain('temari.message.sent.v1');
  });

  it('fails a message from any status', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);
    await delivery(db, { message_id: reply.message_id, status: 'sent' });
    await delivery(db, { message_id: reply.message_id, status: 'delivered' });
    await delivery(db, { message_id: reply.message_id, status: 'read' });

    await delivery(db, {
      message_id: reply.message_id,
      status: 'failed',
      error: 'provider rejected',
    });

    expect(await stored(db, reply.message_id)).toMatchObject({
      status: 'failed',
      error: 'provider rejected',
    });
    const failed = await db.select().from(outbox).where(eq(outbox.type, 'temari.message.failed.v1'));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.envelope.data).toMatchObject({
      message_id: reply.message_id,
      error: 'provider rejected',
    });
  });

  it('refuses a backward step', async () => {
    const db = await freshDb();
    const reply = await queuedReply(db);
    await delivery(db, { message_id: reply.message_id, status: 'sent' });
    await delivery(db, { message_id: reply.message_id, status: 'delivered' });

    await expect(delivery(db, { message_id: reply.message_id, status: 'sent' }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(await stored(db, reply.message_id)).toMatchObject({ status: 'delivered' });
  });
});
