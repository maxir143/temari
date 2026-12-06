import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  context,
  freshDb,
  integrationActor,
  phone,
  seedLead,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { conversations, messages } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent } from '../pipeline.ts';
import { messageStatusHandler } from './message-status.ts';

type StatusResult = { output: { message_id: string; status: string }; events: EmittedEvent[] };

function change(db: Db, input: unknown): Promise<StatusResult> {
  return withAccount(db, accountA, (tx) =>
    messageStatusHandler(tx, input, context(accountA, integrationActor))) as Promise<StatusResult>;
}

describe('message.status', () => {
  let db: Db;
  let conversationId: string;
  let messageId: string;

  beforeEach(async () => {
    db = await freshDb();
    const { leadId, connectionId } = await seedLead(db);
    conversationId = newId();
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
      providerMessageId: 'provider-1',
      sentBy: apiKeyActor,
    });
  });

  it('moves forward and emits a status_changed event', async () => {
    const result = await change(db, { message_id: messageId, status: 'sent' });

    expect(result.output).toEqual({ message_id: messageId, status: 'sent' });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.message.status_changed.v1',
      accountId: accountA,
      subject: `message/${messageId}`,
      data: { message_id: messageId, from: 'queued', to: 'sent' },
    });
    const [message] = await db.select().from(messages);
    expect(message?.status).toBe('sent');
  });

  it('accepts a provider id with the conversation', async () => {
    const result = await change(db, {
      conversation_id: conversationId,
      provider_message_id: 'provider-1',
      status: 'delivered',
    });
    expect(result.output).toEqual({ message_id: messageId, status: 'delivered' });
  });

  it('rejects backwards transitions and unknown messages', async () => {
    await change(db, { message_id: messageId, status: 'read' });
    await expect(change(db, { message_id: messageId, status: 'queued' })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'invalid status transition: read -> queued',
    });
    await expect(change(db, {
      message_id: '018f0000-0000-7000-8000-000000000099',
      status: 'sent',
    })).rejects.toMatchObject({ code: 'invalid_input', message: 'message not found' });
    const [message] = await db.select().from(messages);
    expect(message?.status).toBe('read');
  });

  it('stores the provider id on the first status update and never overwrites it', async () => {
    await db.update(messages).set({ providerMessageId: null }).where(eq(messages.id, messageId));

    const result = await change(db, {
      message_id: messageId,
      status: 'sent',
      provider_message_id: 'provider-2',
    });
    expect(result.output).toEqual({ message_id: messageId, status: 'sent' });

    await change(db, {
      message_id: messageId,
      status: 'delivered',
      provider_message_id: 'provider-3',
    });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'delivered', providerMessageId: 'provider-2' });
  });

  it('allows any status to fail and records the error', async () => {
    const result = await change(db, {
      message_id: messageId,
      status: 'failed',
      error: 'provider rejected',
    });
    expect(result.events[0]?.data).toEqual({
      message_id: messageId,
      from: 'queued',
      to: 'failed',
    });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'failed', error: 'provider rejected' });
  });

  it('does not emit an event for a no-op transition', async () => {
    const result = await change(db, { message_id: messageId, status: 'queued' });
    expect(result.events).toEqual([]);
  });

  it('never leaves a terminal status for an earlier status', async () => {
    await change(db, { message_id: messageId, status: 'failed', error: 'provider rejected' });
    await expect(change(db, { message_id: messageId, status: 'sent' })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'invalid status transition: failed -> sent',
    });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'failed', error: 'provider rejected' });
  });

  it('allows any live status to fail but not to move back from received', async () => {
    await change(db, { message_id: messageId, status: 'read' });
    await expect(change(db, { message_id: messageId, status: 'failed', error: 'bounce' }))
      .resolves.toMatchObject({ output: { status: 'failed' } });

    const receivedId = newId();
    await db.insert(messages).values({
      id: receivedId,
      accountId: accountA,
      conversationId,
      direction: 'inbound',
      body: 'Hola',
      status: 'received',
      providerMessageId: 'provider-2',
      sentBy: apiKeyActor,
    });
    await expect(change(db, { message_id: receivedId, status: 'sent' })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'invalid status transition: received -> sent',
    });
  });

  it('with expected_from, changes nothing when the message already left that status', async () => {
    await change(db, { message_id: messageId, status: 'sending' });
    const result = await change(db, {
      message_id: messageId,
      status: 'failed',
      error: 'connection_disabled',
      expected_from: 'queued',
    });
    expect(result).toMatchObject({ output: { status: 'sending' }, events: [] });
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'sending', error: null });
  });

  it('with expected_from, applies while the message still has that status', async () => {
    const result = await change(db, {
      message_id: messageId,
      status: 'failed',
      error: 'connection_disabled',
      expected_from: 'queued',
    });
    expect(result.output.status).toBe('failed');
    const [message] = await db.select().from(messages);
    expect(message).toMatchObject({ status: 'failed', error: 'connection_disabled' });
  });
});
