import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  assistantActor,
  context,
  freshDb,
  operatorActor,
  seedLead,
  userActor,
} from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import {
  activities,
  conversations,
  conversationMemories,
  inboundRecords,
  leadContacts,
  leadExternalRefs,
  leadInquiries,
  leadInterests,
  leadMerges,
  leadQuestions,
  leads,
  messages,
  outbox,
  properties,
} from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { loadAssistantContext } from '../assistant/context.ts';
import { executeCommand } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

async function merge(
  db: Db,
  leadId: string,
  mergedLeadId: string,
  ctx = context(accountA, userActor),
): Promise<{ lead_id: string }> {
  return executeCommand(db, 'lead.merge', {
    lead_id: leadId,
    merged_lead_id: mergedLeadId,
  }, ctx) as Promise<{ lead_id: string }>;
}

async function getLead(db: Db, leadId: string, ctx = context(accountA, userActor)) {
  return executeQuery(db, 'lead.get', { lead_id: leadId, include_metadata: true }, ctx) as Promise<{
    id: string;
    name: string | null;
    playbook: string;
    agent_name: string | null;
    stage: string;
    assistant_state: string;
    qualification: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    ref_source: string | null;
    ref_id: string | null;
    anchor_property_id: string | null;
    opt_out_requested: boolean;
    tags: string[];
    contacts: Array<{ kind: string; value: string; is_primary: boolean }>;
    external_refs: Array<{ ref_source: string; ref_id: string }>;
    inquiries: Array<{ id: string }>;
    appointments: Array<{ id: string; status: string }>;
    interests: Array<{
      property_id: string; name: string; interested_at: string | null; offered_at: string | null;
    }>;
    questions: Array<{ question_id: string }>;
  }>;
}

async function eventsOf(db: Db, type?: string) {
  const rows = await db.select().from(outbox);
  return type ? rows.filter((row) => row.type === type) : rows;
}

describe('lead.merge', () => {
  it('moves messages, contacts, refs, visits and memories onto the survivor with one primary contact per kind', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, {
      leadPhone: '+525512345601',
      leadEmail: 'survivor@example.com',
      ref_source: 'host',
      ref_id: 'survivor-ref',
    });
    const merged = await seedLead(db, {
      leadPhone: '+525512345602',
      leadEmail: 'merged@example.com',
      ref_source: 'other',
      ref_id: 'merged-ref',
    });
    await db.insert(leadExternalRefs).values([
      { id: newId(), accountId: accountA, leadId: survivor.leadId, source: 'host', externalId: 'survivor-ref' },
      { id: newId(), accountId: accountA, leadId: merged.leadId, source: 'other', externalId: 'merged-ref' },
    ]);
    const now = new Date();
    const past = new Date(now.getTime() - 2 * 3600_000);
    const future = new Date(now.getTime() + 24 * 3600_000);

    const survivorConversation = newId();
    const mergedConversation = newId();
    await db.insert(conversations).values([
      {
        id: survivorConversation, accountId: accountA, leadId: survivor.leadId,
        channel: 'chat', service: 'whatsapp', leadAddress: '+525512345601',
        tags: ['complaint'], meta: { transport: { 'chat:whatsapp': { address: '+525512345601', transport_ref: 's' } } },
      },
      {
        id: mergedConversation, accountId: accountA, leadId: merged.leadId,
        channel: 'chat', service: 'whatsapp', leadAddress: '+525512345602',
        tags: ['legal'],
        meta: { transport: { 'chat:whatsapp': { address: '+525512345602', transport_ref: 'm' }, 'email:': { address: 'merged@example.com', transport_ref: null } } },
      },
    ]);
    await db.insert(messages).values([
      {
        id: newId(), accountId: accountA, conversationId: survivorConversation,
        direction: 'inbound', body: 'survivor message', status: 'received', sentBy: userActor,
      },
      {
        id: newId(), accountId: accountA, conversationId: mergedConversation,
        direction: 'inbound', body: 'merged message', status: 'received', sentBy: userActor,
      },
    ]);
    await db.insert(conversationMemories).values([
      { id: newId(), accountId: accountA, conversationId: survivorConversation, text: 'survivor memory' },
      { id: newId(), accountId: accountA, conversationId: mergedConversation, text: 'merged memory' },
    ]);
    await db.insert(activities).values([
      {
        id: newId(), accountId: accountA, leadId: survivor.leadId, kind: 'appointment', status: 'scheduled',
        startsAt: past, endsAt: new Date(past.getTime() + 3600_000), createdBy: userActor,
      },
      {
        id: newId(), accountId: accountA, leadId: merged.leadId, kind: 'appointment', status: 'scheduled',
        startsAt: future, endsAt: new Date(future.getTime() + 3600_000), createdBy: userActor,
      },
    ]);
    await db.insert(leadInquiries).values([
      {
        id: newId(), accountId: accountA, leadId: survivor.leadId, source: 'api',
        conflictLeadIds: [merged.leadId],
      },
      {
        id: newId(), accountId: accountA, leadId: merged.leadId, source: 'whatsapp',
        conflictLeadIds: [merged.leadId],
      },
    ]);

    expect(await merge(db, survivor.leadId, merged.leadId)).toEqual({ lead_id: survivor.leadId });

    const read = await getLead(db, survivor.leadId);
    expect(read.contacts.filter((contact) => contact.kind === 'phone')).toHaveLength(2);
    expect(read.contacts.filter((contact) => contact.kind === 'email')).toHaveLength(2);
    expect(read.contacts.filter((contact) => contact.kind === 'phone' && contact.is_primary)).toHaveLength(1);
    expect(read.contacts.filter((contact) => contact.kind === 'email' && contact.is_primary)).toHaveLength(1);
    expect(read.external_refs.map((ref) => `${ref.ref_source}:${ref.ref_id}`).sort())
      .toEqual(['host:survivor-ref', 'other:merged-ref']);
    expect(read.appointments).toHaveLength(2);
    expect(read.inquiries).toHaveLength(2);
    expect(read.tags.sort()).toEqual(['complaint', 'legal']);

    const survivorSession = (await db.select().from(conversations))
      .find((row) => row.leadId === survivor.leadId)!;
    expect(await db.select().from(conversations)).toHaveLength(1);
    expect(survivorSession.meta.transport).toEqual({
      'chat:whatsapp': { address: '+525512345601', transport_ref: 's' },
      'email:': { address: 'merged@example.com', transport_ref: null },
    });
    const storedMessages = await db.select().from(messages);
    expect(storedMessages).toHaveLength(2);
    expect(storedMessages.every((row) => row.conversationId === survivorSession.id)).toBe(true);
    const survivorContext = await loadAssistantContext(db, accountA, survivor.leadId);
    expect(survivorContext?.memory.sort()).toEqual(['merged memory', 'survivor memory']);
    const conflictUpdates = await db.select().from(leadInquiries);
    expect(conflictUpdates.every((row) => row.leadId === survivor.leadId)).toBe(true);
    expect(conflictUpdates.every((row) => !row.conflictLeadIds.includes(merged.leadId))).toBe(true);
    expect(conflictUpdates.every((row) => row.conflictLeadIds.includes(survivor.leadId))).toBe(true);
    expect(await db.select().from(leads)).toHaveLength(1);
    expect(await db.select().from(leadMerges)).toEqual([
      expect.objectContaining({ accountId: accountA, mergedLeadId: merged.leadId, leadId: survivor.leadId }),
    ]);
    const mergedEvents = await eventsOf(db, 'temari.lead.merged.v1');
    expect(mergedEvents).toHaveLength(1);
    expect(mergedEvents[0]!.envelope).toMatchObject({
      subject: `lead/${survivor.leadId}`,
      data: {
        lead_id: survivor.leadId,
        merged_lead_id: merged.leadId,
        ref_source: 'host',
        ref_id: 'survivor-ref',
      },
    });
  });

  it('keeps survivor values and fills blanks for lead fields, qualification and metadata', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, {
      leadPhone: '+525512345611',
      leadEmail: null,
    });
    const merged = await seedLead(db, {
      leadPhone: '+525512345612',
      leadEmail: 'merged@example.com',
      ref_source: 'host',
      ref_id: 'merged-ref',
    });
    const now = new Date();
    await db.update(leads).set({
      name: 'Survivor',
      context: null,
      agentName: 'Agent S',
      playbook: null,
      qualification: { budget_min: 100, currency: 'MXN' },
      metadata: { shared: 'survivor', onlySurvivor: 1 },
      updatedAt: now,
    }).where(eq(leads.id, survivor.leadId));
    await db.update(leads).set({
      name: 'Merged',
      context: 'listing context',
      agentName: 'Agent M',
      playbook: 'property_visit',
      qualification: { budget_min: 200, zone: 'Polanco', currency: 'USD' },
      metadata: { shared: 'merged', onlyMerged: true },
      updatedAt: now,
    }).where(eq(leads.id, merged.leadId));

    await merge(db, survivor.leadId, merged.leadId);

    const read = await getLead(db, survivor.leadId);
    expect(read.name).toBe('Survivor');
    expect(read.agent_name).toBe('Agent S');
    expect(read.playbook).toBe('property_visit');
    expect(read.ref_source).toBe('host');
    expect(read.ref_id).toBe('merged-ref');
    expect(read.qualification).toMatchObject({
      budget_min: 100,
      currency: 'MXN',
      zone: 'Polanco',
    });
    expect(read.metadata).toEqual({
      shared: 'survivor',
      onlySurvivor: 1,
      onlyMerged: true,
    });
    const assistant = await loadAssistantContext(db, accountA, survivor.leadId);
    expect(assistant?.lead.context).toBe('listing context');
  });

  it('opts the survivor out when the merged lead was opted out and refuses assistant sends', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345621', leadEmail: null });
    const merged = await seedLead(db, {
      leadPhone: '+525512345622', leadEmail: null, assistantState: 'opted_out',
    });

    await merge(db, survivor.leadId, merged.leadId);

    expect((await getLead(db, survivor.leadId)).assistant_state).toBe('opted_out');
    await expect(executeCommand(
      db,
      'message.reply',
      { lead_id: survivor.leadId, body: 'Hola' },
      context(accountA, assistantActor),
    )).rejects.toMatchObject({ code: 'forbidden', message: 'lead opted out' });
    expect(await db.select().from(messages)).toEqual([]);
  });

  it('moves a new survivor to appointment through the guarded stage function and emits stage_changed', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345631', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345632', leadEmail: null });
    await db.update(leads).set({ stage: 'appointment' }).where(eq(leads.id, merged.leadId));

    await merge(db, survivor.leadId, merged.leadId);

    expect((await getLead(db, survivor.leadId)).stage).toBe('appointment');
    const stageEvents = await eventsOf(db, 'temari.lead.stage_changed.v1');
    expect(stageEvents).toHaveLength(1);
    expect(stageEvents[0]!.envelope.data).toMatchObject({
      lead_id: survivor.leadId,
      from: 'new',
      to: 'appointment',
    });
  });

  it('keeps a trashed survivor trashed', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345641', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345642', leadEmail: null });
    await db.update(leads).set({ stage: 'trash' }).where(eq(leads.id, survivor.leadId));
    await db.update(leads).set({ stage: 'appointment' }).where(eq(leads.id, merged.leadId));

    await merge(db, survivor.leadId, merged.leadId);

    expect((await getLead(db, survivor.leadId)).stage).toBe('trash');
    expect(await eventsOf(db, 'temari.lead.stage_changed.v1')).toEqual([]);
  });

  it('refuses the same lead and writes nothing', async () => {
    const db = await freshDb();
    const lead = await seedLead(db, { leadPhone: '+525512345651', leadEmail: null });

    await expect(merge(db, lead.leadId, lead.leadId)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'same lead',
    });
    expect(await db.select().from(leads)).toHaveLength(1);
    expect(await db.select().from(leadMerges)).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('refuses when both leads have a future scheduled visit and writes nothing', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345661', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345662', leadEmail: null });
    const future = new Date(Date.now() + 24 * 3600_000);
    for (const leadId of [survivor.leadId, merged.leadId]) {
      await db.insert(activities).values({
        id: newId(), accountId: accountA, leadId, kind: 'appointment', status: 'scheduled',
        startsAt: future, endsAt: new Date(future.getTime() + 3600_000), createdBy: userActor,
      });
    }

    await expect(merge(db, survivor.leadId, merged.leadId)).rejects.toMatchObject({
      code: 'conflict',
      message: 'both leads have a future visit',
    });
    expect(await db.select().from(leads)).toHaveLength(2);
    expect(await db.select().from(leadMerges)).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it.each(['survivor', 'merged'] as const)(
    'refuses when the %s lead has a live assistant run and writes nothing',
    async (side) => {
      const db = await freshDb();
      const survivor = await seedLead(db, { leadPhone: '+525512345671', leadEmail: null });
      const merged = await seedLead(db, { leadPhone: '+525512345672', leadEmail: null });
      const target = side === 'survivor' ? survivor.leadId : merged.leadId;
      await db.update(leads).set({
        assistantRunId: newId(),
        assistantRunUntil: new Date(Date.now() + 60_000),
      }).where(eq(leads.id, target));

      await expect(merge(db, survivor.leadId, merged.leadId)).rejects.toMatchObject({
        code: 'conflict',
        message: 'assistant run active',
      });
      expect(await db.select().from(leads)).toHaveLength(2);
      expect(await db.select().from(leadMerges)).toEqual([]);
      expect(await db.select().from(outbox)).toEqual([]);
    },
  );

  it('resolves message.receive and lead.get from the old id to the survivor', async () => {
    const db = await freshDb();
    const merged = await seedLead(db, { leadPhone: '+525512345681', leadEmail: null });
    const survivor = await seedLead(db, { leadPhone: '+525512345682', leadEmail: null, ref_source: 'host', ref_id: 's-ref' });
    await merge(db, survivor.leadId, merged.leadId);

    const received = await executeCommand(db, 'message.receive', {
      lead_id: merged.leadId,
      body: 'Hola desde el id viejo',
      channel: 'chat',
    }, context(accountA, userActor)) as { conversation_id: string; message_id: string };
    const [session] = await db.select().from(conversations).where(eq(conversations.leadId, survivor.leadId));
    expect(received.conversation_id).toBe(session!.id);
    expect((await getLead(db, merged.leadId)).id).toBe(survivor.leadId);
    const receivedEvent = (await eventsOf(db, 'temari.message.received.v1'))[0]!;
    expect(receivedEvent.envelope.data).toMatchObject({ lead_id: survivor.leadId });
  });

  it('flattens a chain A into B into C so A resolves to C', async () => {
    const db = await freshDb();
    const leadA = await seedLead(db, { leadPhone: '+525512345691', leadEmail: null });
    const leadB = await seedLead(db, { leadPhone: '+525512345692', leadEmail: null });
    const leadC = await seedLead(db, { leadPhone: '+525512345693', leadEmail: null });
    await merge(db, leadB.leadId, leadA.leadId);
    await merge(db, leadC.leadId, leadB.leadId);

    expect((await getLead(db, leadA.leadId)).id).toBe(leadC.leadId);
    expect((await getLead(db, leadB.leadId)).id).toBe(leadC.leadId);
    const received = await executeCommand(db, 'message.receive', {
      lead_id: leadA.leadId,
      body: 'Hola',
      channel: 'chat',
    }, context(accountA, userActor)) as { conversation_id: string };
    const [session] = await db.select().from(conversations).where(eq(conversations.leadId, leadC.leadId));
    expect(received.conversation_id).toBe(session!.id);
    const mappings = await db.select().from(leadMerges).where(eq(leadMerges.accountId, accountA));
    expect(mappings.map((row) => `${row.mergedLeadId}->${row.leadId}`).sort()).toEqual([
      `${leadA.leadId}->${leadC.leadId}`,
      `${leadB.leadId}->${leadC.leadId}`,
    ].sort());
  });

  it('makes lead.ingest by the merged lead phone or ref reach the survivor', async () => {
    const db = await freshDb();
    const merged = await seedLead(db, {
      leadPhone: '+525512345701', leadEmail: null, ref_source: 'host', ref_id: 'merged-ref',
    });
    const survivor = await seedLead(db, { leadPhone: '+525512345702', leadEmail: null });
    await db.insert(leadExternalRefs).values({
      id: newId(), accountId: accountA, leadId: merged.leadId,
      source: 'host', externalId: 'merged-ref',
    });
    await merge(db, survivor.leadId, merged.leadId);

    const byPhone = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+52 55 1234 5701' }],
      source: 'api',
    }, context(accountA, userActor)) as { lead_id: string; created: boolean };
    expect(byPhone).toEqual({ lead_id: survivor.leadId, created: false });

    const byRef = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+525512345703' }],
      source: 'api',
      ref_source: 'host',
      ref_id: 'merged-ref',
    }, context(accountA, userActor)) as { lead_id: string; created: boolean };
    expect(byRef).toEqual({ lead_id: survivor.leadId, created: false });
    expect(await db.select().from(leads)).toHaveLength(1);
  });

  it('keeps the merge repeatable with no extra event', async () => {
    const db = await freshDb();
    const merged = await seedLead(db, { leadPhone: '+525512345711', leadEmail: null });
    const survivor = await seedLead(db, { leadPhone: '+525512345712', leadEmail: null });
    await merge(db, survivor.leadId, merged.leadId);

    const again = await merge(db, survivor.leadId, merged.leadId);

    expect(again).toEqual({ lead_id: survivor.leadId });
    expect(await eventsOf(db, 'temari.lead.merged.v1')).toHaveLength(1);
    expect(await db.select().from(leadMerges)).toHaveLength(1);
  });

  it('does not let another account merge or resolve these leads', async () => {
    const db = await freshDb();
    const merged = await seedLead(db, { leadPhone: '+525512345721', leadEmail: null });
    const survivor = await seedLead(db, { leadPhone: '+525512345722', leadEmail: null });

    await expect(merge(db, survivor.leadId, merged.leadId, context(accountB, userActor)))
      .rejects.toMatchObject({ code: 'invalid_input', message: 'lead not found' });
    expect(await db.select().from(leads)).toHaveLength(2);

    await merge(db, survivor.leadId, merged.leadId);
    await expect(getLead(db, merged.leadId, context(accountB, userActor)))
      .rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'message.receive', {
      lead_id: merged.leadId,
      body: 'Hola',
      channel: 'chat',
    }, context(accountB, userActor))).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'lead not found',
    });
    expect(await db.select().from(leadMerges).where(eq(leadMerges.accountId, accountB))).toEqual([]);
  });

  it('refuses the assistant actor', async () => {
    const db = await freshDb();
    const merged = await seedLead(db, { leadPhone: '+525512345731', leadEmail: null });
    const survivor = await seedLead(db, { leadPhone: '+525512345732', leadEmail: null });

    await expect(merge(db, survivor.leadId, merged.leadId, context(accountA, assistantActor)))
      .rejects.toMatchObject({ code: 'forbidden' });
    expect(await db.select().from(leads)).toHaveLength(2);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('accepts the operator actor', async () => {
    const db = await freshDb();
    const merged = await seedLead(db, { leadPhone: '+525512345741', leadEmail: null });
    const survivor = await seedLead(db, { leadPhone: '+525512345742', leadEmail: null });

    expect(await merge(db, survivor.leadId, merged.leadId, context(accountA, operatorActor)))
      .toEqual({ lead_id: survivor.leadId });
  });

  it.each(['survivor', 'merged'] as const)(
    'keeps an open opt-out request on the %s session on the survivor',
    async (side) => {
      const db = await freshDb();
      const survivor = await seedLead(db, { leadPhone: '+525512345751', leadEmail: null });
      const merged = await seedLead(db, { leadPhone: '+525512345752', leadEmail: null });
      const requestedAt = new Date('2026-12-20T10:00:00.000Z');
      await db.insert(conversations).values([
        {
          id: newId(), accountId: accountA, leadId: survivor.leadId, channel: 'chat',
          ...(side === 'survivor' ? { optOutRequestedAt: requestedAt } : {}),
        },
        {
          id: newId(), accountId: accountA, leadId: merged.leadId, channel: 'chat',
          ...(side === 'merged' ? { optOutRequestedAt: requestedAt } : {}),
        },
      ]);

      await merge(db, survivor.leadId, merged.leadId);

      const sessions = await db.select().from(conversations)
        .where(eq(conversations.leadId, survivor.leadId));
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.optOutRequestedAt).toEqual(requestedAt);
      expect((await getLead(db, survivor.leadId)).opt_out_requested).toBe(true);
    },
  );

  it('points an inbound record of the merged lead at the survivor', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345761', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345762', leadEmail: null });
    const inboundId = newId();
    await db.insert(inboundRecords).values({
      id: inboundId,
      accountId: accountA,
      connectionId: merged.connectionId,
      source: 'api',
      dedupKey: 'inbound-merge-1',
      payload: { hello: 'world' },
      status: 'received',
      leadId: merged.leadId,
    });

    await merge(db, survivor.leadId, merged.leadId);

    const [row] = await db.select().from(inboundRecords)
      .where(eq(inboundRecords.id, inboundId));
    expect(row?.leadId).toBe(survivor.leadId);
  });

  it.each([
    ['paused', 'handoff', 'paused'],
    ['handoff', 'paused', 'paused'],
    ['handoff', 'active', 'handoff'],
    ['active', 'handoff', 'handoff'],
  ] as const)(
    'takes the most restrictive assistant state: survivor %s, merged %s -> %s',
    async (survivorState, mergedState, expected) => {
      const db = await freshDb();
      const survivor = await seedLead(db, {
        leadPhone: '+525512345771', leadEmail: null, assistantState: survivorState,
      });
      const merged = await seedLead(db, {
        leadPhone: '+525512345772', leadEmail: null, assistantState: mergedState,
      });

      await merge(db, survivor.leadId, merged.leadId);

      expect((await getLead(db, survivor.leadId)).assistant_state).toBe(expected);
    },
  );

  it.each([
    ['earlier survivor', '2026-12-20T10:00:00.000Z', '2026-12-21T10:00:00.000Z', '2026-12-21T10:00:00.000Z'],
    ['later survivor', '2026-12-21T10:00:00.000Z', '2026-12-20T10:00:00.000Z', '2026-12-21T10:00:00.000Z'],
    ['both null', null, null, null],
  ] as const)(
    'keeps the later reply_until (%s)',
    async (_name, survivorUntil, mergedUntil, expected) => {
      const db = await freshDb();
      const survivor = await seedLead(db, { leadPhone: '+525512345781', leadEmail: null });
      const merged = await seedLead(db, { leadPhone: '+525512345782', leadEmail: null });
      await db.update(leads).set({
        replyUntil: survivorUntil === null ? null : new Date(survivorUntil),
      }).where(eq(leads.id, survivor.leadId));
      await db.update(leads).set({
        replyUntil: mergedUntil === null ? null : new Date(mergedUntil),
      }).where(eq(leads.id, merged.leadId));

      await merge(db, survivor.leadId, merged.leadId);

      const [row] = await db.select({ replyUntil: leads.replyUntil })
        .from(leads).where(eq(leads.id, survivor.leadId));
      expect(row?.replyUntil).toEqual(expected === null ? null : new Date(expected));
    },
  );

  it('fills the anchor property and emits the merged ref when the survivor has none', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345791', leadEmail: null });
    const merged = await seedLead(db, {
      leadPhone: '+525512345792',
      leadEmail: null,
      ref_source: 'host',
      ref_id: 'merged-ref',
    });
    const propertyId = newId();
    await db.insert(properties).values({
      id: propertyId, accountId: accountA, kind: 'house', name: 'Casa Ancla', active: true,
    });
    await db.update(leads).set({ anchorPropertyId: propertyId })
      .where(eq(leads.id, merged.leadId));

    await merge(db, survivor.leadId, merged.leadId);

    expect((await getLead(db, survivor.leadId)).anchor_property_id).toBe(propertyId);
    const mergedEvent = (await eventsOf(db, 'temari.lead.merged.v1'))[0]!;
    expect(mergedEvent.envelope.data).toMatchObject({
      lead_id: survivor.leadId,
      merged_lead_id: merged.leadId,
      ref_source: 'host',
      ref_id: 'merged-ref',
    });
  });

  it('keeps the survivor language and scope and fills the blanks from the merged lead', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345801', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345802', leadEmail: null });
    const propertyId = newId();
    await db.insert(properties).values({
      id: propertyId, accountId: accountA, kind: 'house', name: 'Casa Escopo', active: true,
    });
    await db.update(leads).set({ language: 'es' }).where(eq(leads.id, survivor.leadId));
    await db.update(leads).set({ language: 'en', scopeTags: ['fractional'], scopePropertyId: propertyId })
      .where(eq(leads.id, merged.leadId));

    await merge(db, survivor.leadId, merged.leadId);

    const read = await executeQuery(db, 'lead.get', {
      lead_id: survivor.leadId,
    }, context(accountA, userActor)) as { language: string | null; scope: { tags: string[]; property_id: string | null } };
    expect(read.language).toBe('es');
    expect(read.scope).toEqual({ tags: ['fractional'], property_id: propertyId });
  });

  it('moves interests and keeps the latest of each time on the same property', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345811', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345812', leadEmail: null });
    const sharedProperty = newId();
    const movedProperty = newId();
    await db.insert(properties).values([
      { id: sharedProperty, accountId: accountA, kind: 'house', name: 'Compartida', active: true },
      { id: movedProperty, accountId: accountA, kind: 'house', name: 'Movida', active: true },
    ]);
    const at = (hour: number) => new Date(Date.UTC(2026, 5, 1, hour));
    await db.insert(leadInterests).values([
      {
        accountId: accountA, leadId: survivor.leadId, propertyId: sharedProperty,
        interestedAt: at(1), offeredAt: at(5), createdAt: at(1), updatedAt: at(5),
      },
      {
        accountId: accountA, leadId: merged.leadId, propertyId: sharedProperty,
        interestedAt: at(4), offeredAt: at(2), createdAt: at(2), updatedAt: at(4),
      },
      {
        accountId: accountA, leadId: merged.leadId, propertyId: movedProperty,
        interestedAt: null, offeredAt: at(3), createdAt: at(3), updatedAt: at(3),
      },
    ]);

    await merge(db, survivor.leadId, merged.leadId);

    const interests = (await getLead(db, survivor.leadId)).interests;
    expect(interests.map((interest) => ({
      property_id: interest.property_id,
      name: interest.name,
      interested_at: interest.interested_at,
      offered_at: interest.offered_at,
    }))).toEqual([
      {
        property_id: sharedProperty,
        name: 'Compartida',
        interested_at: at(4).toISOString(),
        offered_at: at(5).toISOString(),
      },
      {
        property_id: movedProperty,
        name: 'Movida',
        interested_at: null,
        offered_at: at(3).toISOString(),
      },
    ]);
    expect(await db.select().from(leadInterests)).toHaveLength(2);
  });

  it('moves open questions of the merged lead to the survivor', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345821', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345822', leadEmail: null });
    const { message_id: messageId } = await executeCommand(db, 'message.receive', {
      lead_id: merged.leadId, body: 'Hola, ¿tienen estacionamiento?', channel: 'chat',
    }, context(accountA, userActor)) as { message_id: string };
    const saved = await executeCommand(db, 'lead.question_save', {
      lead_id: merged.leadId, message_id: messageId, missing: 'Cupos de estacionamiento por departamento',
    }, context(accountA, operatorActor)) as { question_id: string };

    await merge(db, survivor.leadId, merged.leadId);

    const rows = await db.select().from(leadQuestions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: saved.question_id, leadId: survivor.leadId });
    const lead = await getLead(db, survivor.leadId);
    expect(lead.questions.map((question) => question.question_id)).toEqual([saved.question_id]);
  });

  it('refuses merged metadata over 16 KB and writes nothing', async () => {
    const db = await freshDb();
    const survivor = await seedLead(db, { leadPhone: '+525512345801', leadEmail: null });
    const merged = await seedLead(db, { leadPhone: '+525512345802', leadEmail: null });
    const survivorMetadata = { a: 'x'.repeat(10000) };
    await db.update(leads).set({ metadata: survivorMetadata })
      .where(eq(leads.id, survivor.leadId));
    await db.update(leads).set({ metadata: { b: 'y'.repeat(10000) } })
      .where(eq(leads.id, merged.leadId));

    await expect(merge(db, survivor.leadId, merged.leadId)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'metadata exceeds 16 KB',
    });
    expect(await db.select().from(leads)).toHaveLength(2);
    expect(await db.select().from(leadMerges)).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
    const [storedSurvivor] = await db.select().from(leads)
      .where(eq(leads.id, survivor.leadId));
    expect(storedSurvivor?.metadata).toEqual(survivorMetadata);
  });
});
