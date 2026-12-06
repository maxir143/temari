import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  phone,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { connections, conversations, messages, outbox } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

describe('message.retry', () => {
  let db: Db;
  let messageId: string;
  let conversationId: string;
  let connectionId: string;

  beforeEach(async () => {
    db = await freshDb();
    const seeded = await seedLead(db);
    connectionId = seeded.connectionId;
    conversationId = newId();
    messageId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId: seeded.leadId,
      channel: 'whatsapp',
      connectionId,
      leadAddress: phone,
    });
    await db.insert(messages).values({
      id: messageId,
      accountId: accountA,
      conversationId,
      direction: 'outbound',
      body: 'Hola',
      status: 'sending',
      sentBy: userActor,
      updatedAt: new Date(Date.now() - 6 * 60_000),
    });
  });

  it.each([
    ['user', userActor],
    ['api_key', apiKeyActor],
  ] as const)('requeues a sending message and emits dispatch for %s', async (_type, actor) => {
    await expect(executeCommand(
      db, 'message.retry', { message_id: messageId }, context(accountA, actor),
    )).resolves.toEqual({ retried: true });

    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ id: messageId, status: 'queued' });
    const [event] = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.message.outbound_requested.v1'));
    expect(event).toMatchObject({
      accountId: accountA,
      subject: `message/${messageId}`,
      lane: `send:${connectionId}`,
    });
    expect(event?.envelope.data).toEqual({
      message_id: messageId,
      conversation_id: conversationId,
      channel: 'whatsapp',
      connection_id: connectionId,
    });
  });

  it('refuses a message that is not sending', async () => {
    for (const status of ['queued', 'sent'] as const) {
      await db.update(messages).set({ status }).where(eq(messages.id, messageId));
      await expect(executeCommand(
        db, 'message.retry', { message_id: messageId }, context(accountA, userActor),
      )).rejects.toMatchObject({ code: 'invalid_input', message: 'message not sending' });
      const [message] = await db.select().from(messages);
      expect(message?.status).toBe(status);
    }
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses a retry before the send could have timed out, then accepts it', async () => {
    const run = () => executeCommand(
      db, 'message.retry', { message_id: messageId }, context(accountA, userActor),
    );
    await db.update(messages).set({ updatedAt: new Date(Date.now() - 4 * 60_000) })
      .where(eq(messages.id, messageId));
    await expect(run()).rejects.toMatchObject({ code: 'invalid_input' });
    expect((await db.select().from(messages))[0]?.status).toBe('sending');
    expect(await db.select().from(outbox)).toEqual([]);

    await db.update(messages).set({ updatedAt: new Date(Date.now() - 6 * 60_000) })
      .where(eq(messages.id, messageId));
    await expect(run()).resolves.toEqual({ retried: true });
  });

  it('refuses a retry on a disabled connection and leaves the message sending', async () => {
    await db.update(connections).set({ status: 'disabled' }).where(eq(connections.id, connectionId));
    await expect(executeCommand(
      db, 'message.retry', { message_id: messageId }, context(accountA, userActor),
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'connection not active' });
    expect((await db.select().from(messages))[0]?.status).toBe('sending');
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses an assistant actor', async () => {
    await expect(executeCommand(
      db, 'message.retry', { message_id: messageId }, context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden' });

    const [message] = await db.select().from(messages);
    expect(message?.status).toBe('sending');
    expect(await db.select().from(outbox)).toEqual([]);
  });
});
