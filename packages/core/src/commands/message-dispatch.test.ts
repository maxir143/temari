import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  assistantActor,
  context,
  freshDb,
  integrationActor,
  phone,
  seedLead,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, leads, messages } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';

const ctx = context(accountA, integrationActor);

describe('message.dispatch', () => {
  let db: Db;
  let leadId: string;
  let messageId: string;

  beforeEach(async () => {
    db = await freshDb();
    const seeded = await seedLead(db);
    leadId = seeded.leadId;
    const { connectionId } = seeded;
    const conversationId = newId();
    messageId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId,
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
      status: 'queued',
      sentBy: integrationActor,
    });
  });

  it('refuses the claim and fails the message when the lead opted out', async () => {
    await db.update(leads)
      .set({ assistantState: 'opted_out' })
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountA)));

    expect(await executeCommand(db, 'message.dispatch', { message_id: messageId }, ctx))
      .toEqual({ claimed: false });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'failed', error: 'lead opted out' });
  });

  it('fails an assistant message when an opt-out request is still pending', async () => {
    await db.update(conversations)
      .set({ optOutRequestedAt: new Date() });
    await db.update(messages)
      .set({ sentBy: assistantActor });

    expect(await executeCommand(db, 'message.dispatch', { message_id: messageId }, ctx))
      .toEqual({ claimed: false });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'failed', error: 'opt out pending' });
  });

  it('does not fail a human message while an opt-out request is pending', async () => {
    await db.update(conversations)
      .set({ optOutRequestedAt: new Date() });

    expect(await executeCommand(db, 'message.dispatch', { message_id: messageId }, ctx))
      .toEqual({ claimed: true });
  });

  it('does not fail an already sending message of an opted-out lead', async () => {
    await db.update(leads)
      .set({ assistantState: 'opted_out' })
      .where(eq(leads.id, leadId));
    await db.update(messages).set({ status: 'sending' }).where(eq(messages.id, messageId));

    expect(await executeCommand(db, 'message.dispatch', { message_id: messageId }, ctx))
      .toEqual({ claimed: false });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'sending', error: null });
  });

  it('lets two concurrent claims succeed exactly once', async () => {
    const results = await Promise.all([
      executeCommand(db, 'message.dispatch', { message_id: messageId }, ctx),
      executeCommand(db, 'message.dispatch', { message_id: messageId }, ctx),
    ]);

    expect(results.map((result) => (result as { claimed: boolean }).claimed).sort())
      .toEqual([false, true]);
    const [message] = await db.select().from(messages);
    expect(message?.status).toBe('sending');
  });

  it('requeues only a sending message', async () => {
    expect(await executeCommand(db, 'message.requeue', { message_id: messageId }, ctx))
      .toEqual({ requeued: false });

    await executeCommand(db, 'message.dispatch', { message_id: messageId }, ctx);
    expect(await executeCommand(db, 'message.requeue', { message_id: messageId }, ctx))
      .toEqual({ requeued: true });
    const [message] = await db.select().from(messages);
    expect(message?.status).toBe('queued');

    await executeCommand(db, 'message.status', { message_id: messageId, status: 'sent' }, ctx);
    expect(await executeCommand(db, 'message.requeue', { message_id: messageId }, ctx))
      .toEqual({ requeued: false });
    const [after] = await db.select().from(messages);
    expect(after?.status).toBe('sent');
  });
});
