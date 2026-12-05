import { describe, expect, it } from 'vitest';
import { conversations, messages } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { accountA, freshDb, phone, seedLead } from '../conversations/test-support.ts';
import { findMessageForStatusCallback } from './records.ts';

describe('status callback lookup', () => {
  it('matches own id or provider id only on allowed channels', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db);
    const conversationId = newId();
    const messageId = newId();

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
      body: 'hola',
      status: 'sent',
      providerMessageId: 'SM-status-test',
      sentBy: { type: 'system', id: 'test' },
    });

    expect(await findMessageForStatusCallback(db, accountA, null, 'SM-status-test', ['whatsapp']))
      .toBe(messageId);
    expect(await findMessageForStatusCallback(db, accountA, null, 'SM-status-test', ['email']))
      .toBeNull();
    expect(await findMessageForStatusCallback(db, accountA, messageId, 'unknown', ['sms', 'whatsapp']))
      .toBe(messageId);
  });
});
