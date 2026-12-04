import type { Actor } from '@temari/contracts';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  integrationActor,
  phone,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import { conversations, leads, messages } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent } from '../pipeline.ts';
import { leadOptOutHandler } from './lead-opt-out.ts';
import { leadOptOutResolveHandler } from './lead-opt-out-resolve.ts';

type OptOutResult = { output: { lead_id: string }; events: EmittedEvent[] };

async function seedPending(db: Awaited<ReturnType<typeof freshDb>>, assistantState = 'active') {
  const { leadId, connectionId } = await seedLead(db, { assistantState });
  await db.insert(conversations).values({
    id: newId(),
    accountId: accountA,
    leadId,
    channel: 'whatsapp',
    connectionId,
    leadAddress: phone,
    optOutRequestedAt: new Date('2026-12-03T18:00:00.000Z'),
  });
  return { leadId, connectionId };
}

function optOut(db: Awaited<ReturnType<typeof freshDb>>, leadId: string, actor: Actor) {
  return withAccount(db, accountA, (tx) =>
    leadOptOutHandler(tx, { lead_id: leadId }, context(accountA, actor))) as Promise<OptOutResult>;
}

function resolve(db: Awaited<ReturnType<typeof freshDb>>, leadId: string) {
  return withAccount(db, accountA, (tx) =>
    leadOptOutResolveHandler(tx, { lead_id: leadId }, context(accountA))) as Promise<OptOutResult>;
}

describe('lead.opt_out', () => {
  it.each([
    ['user', userActor],
    ['api_key', apiKeyActor],
    ['assistant', assistantActor],
  ] as const)('sets opted_out and clears the intent for %s', async (type, actor) => {
    const db = await freshDb();
    const { leadId } = await seedPending(db);

    const result = await optOut(db, leadId, actor);

    expect(result.output).toEqual({ lead_id: leadId });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.lead.opted_out.v1',
      accountId: accountA,
      subject: `lead/${leadId}`,
      data: { lead_id: leadId, by: type },
    });
    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('opted_out');
    const [conversation] = await db.select().from(conversations);
    expect(conversation?.optOutRequestedAt).toBeNull();
  });

  it('fails queued messages in every conversation of the lead only', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedPending(db);
    const secondConversationId = newId();
    await db.insert(conversations).values({
      id: secondConversationId,
      accountId: accountA,
      leadId,
      channel: 'sms',
      connectionId,
      leadAddress: phone,
    });
    const allConversations = await db.select().from(conversations);
    const whatsappId = allConversations.find((row) => row.channel === 'whatsapp')!.id;
    const other = await seedLead(db, {
      leadPhone: '+525512345679',
      leadEmail: 'otra@example.com',
    });
    const otherConversationId = newId();
    await db.insert(conversations).values({
      id: otherConversationId,
      accountId: accountA,
      leadId: other.leadId,
      channel: 'whatsapp',
      connectionId: other.connectionId,
      leadAddress: '+525512345679',
    });

    const queuedWhatsapp = newId();
    const queuedSms = newId();
    const sending = newId();
    const sent = newId();
    const otherQueued = newId();
    const seedRows: { id: string; conversationId: string; status: string }[] = [
      { id: queuedWhatsapp, conversationId: whatsappId, status: 'queued' },
      { id: queuedSms, conversationId: secondConversationId, status: 'queued' },
      { id: sending, conversationId: whatsappId, status: 'sending' },
      { id: sent, conversationId: secondConversationId, status: 'sent' },
      { id: otherQueued, conversationId: otherConversationId, status: 'queued' },
    ];
    await db.insert(messages).values(seedRows.map((row) => ({
      ...row,
      accountId: accountA,
      direction: 'outbound' as const,
      body: 'Hola',
      sentBy: userActor,
    })));

    await optOut(db, leadId, userActor);

    const rows = await db.select().from(messages);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(queuedWhatsapp)).toMatchObject({ status: 'failed', error: 'lead opted out' });
    expect(byId.get(queuedSms)).toMatchObject({ status: 'failed', error: 'lead opted out' });
    expect(byId.get(sending)).toMatchObject({ status: 'sending', error: null });
    expect(byId.get(sent)).toMatchObject({ status: 'sent', error: null });
    expect(byId.get(otherQueued)).toMatchObject({ status: 'queued', error: null });
  });

  it('rejects an integration actor', async () => {
    const db = await freshDb();
    const { leadId } = await seedPending(db);
    await expect(optOut(db, leadId, integrationActor)).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('lead.opt_out_resolve', () => {
  it('clears the intent without changing the assistant state', async () => {
    const db = await freshDb();
    const { leadId } = await seedPending(db, 'opted_out');

    const result = await resolve(db, leadId);

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'temari.lead.opt_out_resolved.v1',
      accountId: accountA,
      subject: `lead/${leadId}`,
      data: { lead_id: leadId },
    });
    const [lead] = await db.select().from(leads);
    expect(lead?.assistantState).toBe('opted_out');
    const [conversation] = await db.select().from(conversations);
    expect(conversation?.optOutRequestedAt).toBeNull();
  });
});
