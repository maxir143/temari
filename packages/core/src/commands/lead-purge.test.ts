import { EventEnvelope } from '@temari/contracts';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { and, eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../db/schema.ts';
import {
  accountA,
  accountB,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  seedLead,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import {
  activities,
  conversationMemories,
  conversations,
  inboundRecords,
  leadContacts,
  leadExternalRefs,
  leadInquiries,
  leadInterests,
  leadLog,
  leadMerges,
  leadQuestions,
  leads,
  messages,
  outbox,
  properties,
} from '../db/schema.ts';
import { newId } from '../ids.ts';
import { markDone, markFailed } from '../outbox.ts';
import { executeCommand } from '../pipeline.ts';

function envelope(id: string, type: string, subject: string, data: unknown, accountId = accountA) {
  return EventEnvelope.parse({
    specversion: '1.0',
    id,
    type,
    source: `temari/accounts/${accountId}`,
    subject,
    time: '2026-12-03T18:00:00Z',
    data,
    temariactor: { type: 'system', id: 'test_runner' },
    temaricorrelation: 'cmd_test_correlation',
  });
}

describe('lead.purge', () => {
  it('erases the lead, its rows and its events, and leaves a second lead intact', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345601', leadEmail: 'survivor@example.com' });
    const target = await seedLead(db, {
      leadPhone: '+525512345602', leadEmail: 'target@example.com', ref_source: 'host', ref_id: 'target-ref',
    });
    const propertyId = newId();
    await db.insert(properties).values({ id: propertyId, accountId: accountA, kind: 'house', name: 'Casa', active: true });

    const survivorConversation = newId();
    const targetConversation = newId();
    const targetMessage = newId();
    const survivorMessage = newId();
    const targetActivity = newId();
    const oldLeadId = newId();
    await db.insert(conversations).values([
      { id: survivorConversation, accountId: accountA, leadId: survivor.leadId, channel: 'chat' },
      { id: targetConversation, accountId: accountA, leadId: target.leadId, channel: 'chat' },
    ]);
    await db.insert(messages).values([
      { id: survivorMessage, accountId: accountA, conversationId: survivorConversation, direction: 'inbound', body: 'hola', status: 'received', sentBy: userActor },
      { id: targetMessage, accountId: accountA, conversationId: targetConversation, direction: 'inbound', body: 'me llamo Ana', status: 'received', sentBy: userActor },
    ]);
    await db.insert(conversationMemories).values({ id: newId(), accountId: accountA, conversationId: targetConversation, text: 'Ana' });
    await db.insert(leadQuestions).values({
      id: newId(), accountId: accountA, leadId: target.leadId, conversationId: targetConversation,
      messageId: targetMessage, missing: 'precio final',
    });
    await db.insert(activities).values({
      id: targetActivity, accountId: accountA, leadId: target.leadId, kind: 'call', status: 'done',
      startsAt: new Date(), createdBy: userActor,
    });
    await db.insert(leadExternalRefs).values({ id: newId(), accountId: accountA, leadId: target.leadId, source: 'host', externalId: 'target-ref' });
    await db.insert(leadInterests).values({ accountId: accountA, leadId: target.leadId, propertyId, interestedAt: new Date() });
    await db.insert(leadLog).values({
      id: newId(), accountId: accountA, leadId: target.leadId, category: 'home_viewed',
      occurredAt: new Date(), createdBy: userActor,
    });
    await db.insert(leadInquiries).values([
      { id: newId(), accountId: accountA, leadId: target.leadId, source: 'host' },
      { id: newId(), accountId: accountA, leadId: survivor.leadId, source: 'host', conflictLeadIds: [target.leadId] },
    ]);
    await db.insert(leadMerges).values({ accountId: accountA, mergedLeadId: oldLeadId, leadId: target.leadId });
    const inboundId = newId();
    await db.insert(inboundRecords).values({
      id: inboundId, accountId: accountA, connectionId: target.connectionId, source: 'api', dedupKey: 'row-1',
      payload: { phone: '+525512345602' }, transformed: { name: 'Ana' }, loadErrors: ['bad email ana@example.com'],
      reason: 'ana@example.com', status: 'loaded', leadId: target.leadId,
    });

    const leadEvent = newId();
    const wrappedEvent = newId();
    const queuedEvent = newId();
    const failedEvent = newId();
    const processingEvent = newId();
    const processingLockedAt = new Date();
    const survivorEvent = newId();
    await db.insert(outbox).values([
      {
        id: leadEvent, accountId: accountA, type: 'temari.lead.ingested.v1', subject: `lead/${target.leadId}`, status: 'done',
        envelope: envelope(leadEvent, 'temari.lead.ingested.v1', `lead/${target.leadId}`, { lead_id: target.leadId }),
      },
      {
        id: wrappedEvent, accountId: accountA, type: 'temari.webhook.delivery_requested.v1', subject: 'webhook_subscription/x', status: 'failed',
        lane: 'webhook:x',
        envelope: envelope(wrappedEvent, 'temari.webhook.delivery_requested.v1', 'webhook_subscription/x', {
          subscription_id: newId(),
          event: { type: 'temari.message.received.v1', data: { message_id: targetMessage } },
        }),
      },
      {
        id: queuedEvent, accountId: accountA, type: 'temari.activity.logged.v1', subject: `activity/${targetActivity}`, status: 'queued',
        envelope: envelope(queuedEvent, 'temari.activity.logged.v1', `activity/${targetActivity}`, { activity_id: targetActivity }),
      },
      {
        id: failedEvent, accountId: accountA, type: 'temari.lead.ingested.v1', subject: `lead/${survivor.leadId}`, status: 'failed',
        envelope: envelope(failedEvent, 'temari.lead.ingested.v1', `lead/${survivor.leadId}`, { lead_id: survivor.leadId }),
      },
      {
        id: processingEvent, accountId: accountA, type: 'temari.lead.ingested.v1', subject: `lead/${target.leadId}`, status: 'processing',
        lockedAt: processingLockedAt,
        envelope: envelope(processingEvent, 'temari.lead.ingested.v1', `lead/${target.leadId}`, { lead_id: target.leadId }),
      },
      {
        id: survivorEvent, accountId: accountA, type: 'temari.lead.ingested.v1', subject: `lead/${survivor.leadId}`, status: 'queued',
        envelope: envelope(survivorEvent, 'temari.lead.ingested.v1', `lead/${survivor.leadId}`, { lead_id: survivor.leadId }),
      },
    ]);

    await expect(executeCommand(db, 'lead.purge', { lead_id: target.leadId }, context(accountA)))
      .resolves.toEqual({ lead_id: target.leadId, purged: true });

    expect(await db.select().from(leads).where(eq(leads.id, target.leadId))).toEqual([]);
    expect(await db.select().from(conversations).where(eq(conversations.leadId, target.leadId))).toEqual([]);
    expect(await db.select().from(messages).where(eq(messages.id, targetMessage))).toEqual([]);
    expect(await db.select().from(activities).where(eq(activities.id, targetActivity))).toEqual([]);
    expect(await db.select().from(leadContacts).where(eq(leadContacts.leadId, target.leadId))).toEqual([]);
    expect(await db.select().from(leadLog).where(eq(leadLog.leadId, target.leadId))).toEqual([]);
    expect(await db.select().from(leadMerges).where(eq(leadMerges.leadId, target.leadId))).toEqual([]);

    const [inbound] = await db.select().from(inboundRecords).where(eq(inboundRecords.id, inboundId));
    expect(inbound).toMatchObject({
      leadId: null, payload: {}, transformed: null, loadErrors: null, reason: null, status: 'loaded',
    });
    expect(inbound!.dedupKey).toBe(`purged/${inboundId}`);

    const [survivorInquiry] = await db.select().from(leadInquiries).where(eq(leadInquiries.leadId, survivor.leadId));
    expect(survivorInquiry!.conflictLeadIds).toEqual([]);

    const remainingEvents = (await db.select({ id: outbox.id }).from(outbox)).map((row) => row.id);
    expect(remainingEvents.sort()).toEqual([failedEvent, survivorEvent].sort());

    expect(await db.select().from(leads).where(eq(leads.id, survivor.leadId))).toHaveLength(1);
    expect(await db.select().from(messages).where(eq(messages.id, survivorMessage))).toHaveLength(1);
    expect(await db.select().from(leadContacts).where(eq(leadContacts.leadId, survivor.leadId))).toHaveLength(2);

    // A row whose claim is gone: the worker's markDone and markFailed must do nothing and not throw.
    await expect(markDone(db, processingEvent, processingLockedAt)).resolves.toBeUndefined();
    await expect(markFailed(db, processingEvent, 'late', processingLockedAt)).resolves.toBeUndefined();
  });

  it('leaves no row that references the lead or its conversation', async () => {
    const db = await freshDb();
    const target = await seedLead(db, { leadPhone: '+525512345603', leadEmail: 'fk@example.com' });
    const conversationId = newId();
    const messageId = newId();
    await db.insert(conversations).values({ id: conversationId, accountId: accountA, leadId: target.leadId, channel: 'chat' });
    await db.insert(messages).values({
      id: messageId, accountId: accountA, conversationId, direction: 'inbound', body: 'hola', status: 'received', sentBy: userActor,
    });
    await db.insert(leadQuestions).values({
      id: newId(), accountId: accountA, leadId: target.leadId, conversationId, messageId, missing: 'cochera',
    });
    await executeCommand(db, 'lead.purge', { lead_id: target.leadId }, context(accountA));

    const tables = Object.values(schema).filter((value) => value instanceof PgTable) as PgTable[];
    const referencing = tables
      .flatMap((table) => getTableConfig(table).foreignKeys.map((fk) => ({ table, ...fk.reference() })))
      .filter(({ foreignTable }) => foreignTable === schema.leads || foreignTable === schema.conversations);
    expect(referencing.length).toBeGreaterThan(5);

    const ids = [target.leadId, conversationId];
    for (const { table, columns } of referencing) {
      const column = columns[0]!;
      const rows = await db.select().from(table).where(inArray(column, ids));
      expect(rows, `${column.name} still holds a purged id`).toEqual([]);
    }
  });

  it('refuses another account and the assistant actor', async () => {
    const db = await freshDb();
    const target = await seedLead(db, { leadPhone: '+525512345604', leadEmail: 'other@example.com' });

    await expect(executeCommand(db, 'lead.purge', { lead_id: target.leadId }, context(accountB)))
      .rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'lead.purge', { lead_id: target.leadId }, context(accountA, assistantActor)))
      .rejects.toMatchObject({ code: 'forbidden' });
    expect(await db.select().from(leads).where(and(eq(leads.id, target.leadId), eq(leads.accountId, accountA))))
      .toHaveLength(1);
  });

  it('stops a later assistant write for the purged lead instead of recreating it', async () => {
    const db = await freshDb();
    const target = await seedLead(db, { leadPhone: '+525512345605', leadEmail: 'late@example.com' });
    await executeCommand(db, 'lead.purge', { lead_id: target.leadId }, context(accountA, apiKeyActor));

    await expect(executeCommand(db, 'conversation.ensure', { lead_id: target.leadId }, context(accountA, systemActor)))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(await db.select().from(conversations).where(eq(conversations.leadId, target.leadId))).toEqual([]);
  });
});
