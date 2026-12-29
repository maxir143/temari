import { leadMerge, type ConversationMeta, type ConversationTag } from '@temari/contracts';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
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
} from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { resolveLeadId } from '../leads/merge.ts';
import { assertMetadataSize } from '../metadata.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import type { EmittedEvent, Handler, Tx } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

type LeadRow = typeof leads.$inferSelect;
type ContactRow = typeof leadContacts.$inferSelect;

const STATE_RANK: Record<string, number> = {
  active: 1,
  handoff: 2,
  paused: 3,
  opted_out: 4,
};

const OPEN_STAGE_RANK: Record<string, number> = {
  new: 0,
  contacted: 1,
  appointment: 2,
};

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Survivor values win; missing keys fill from the merged lead. */
function fillRecord(
  survivor: Record<string, unknown>,
  merged: Record<string, unknown>,
): Record<string, unknown> {
  const result = { ...survivor };
  for (const [key, value] of Object.entries(merged)) {
    if ((result[key] === undefined || result[key] === null) && value !== undefined && value !== null) {
      result[key] = value;
    }
  }
  return result;
}

function laterDate(left: Date | null, right: Date | null): Date | null {
  if (left === null) return right;
  if (right === null) return left;
  return left.getTime() >= right.getTime() ? left : right;
}

function mostRestrictive(left: string, right: string): string {
  return (STATE_RANK[left] ?? 0) >= (STATE_RANK[right] ?? 0) ? left : right;
}

function hasLiveRun(lead: LeadRow, now: Date): boolean {
  return lead.assistantRunId !== null
    && lead.assistantRunUntil !== null
    && lead.assistantRunUntil.getTime() > now.getTime();
}

function mergeConversationMeta(
  survivorMeta: ConversationMeta,
  mergedMeta: ConversationMeta,
): ConversationMeta {
  const s = asRecord(survivorMeta);
  const m = asRecord(mergedMeta);
  const result = { ...m, ...s };
  const transport = {
    ...asRecord(m.transport),
    ...asRecord(s.transport),
  };
  if (s.transport !== undefined || m.transport !== undefined) result.transport = transport;
  return result as ConversationMeta;
}

function joinedTags(left: ConversationTag[], right: ConversationTag[]): ConversationTag[] {
  return [...new Set([...left, ...right])];
}

function pickPrimaryContact(contacts: ContactRow[], survivorId: string, kind: string): string | null {
  const byAge = (a: ContactRow, b: ContactRow) =>
    a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
  const ofKind = contacts.filter((contact) => contact.kind === kind).sort(byAge);
  const survivorContacts = ofKind.filter((contact) => contact.leadId === survivorId);
  const mergedContacts = ofKind.filter((contact) => contact.leadId !== survivorId);
  return (survivorContacts.find((contact) => contact.isPrimary)
    ?? survivorContacts[0]
    ?? mergedContacts.find((contact) => contact.isPrimary)
    ?? mergedContacts[0]
    ?? null)?.id ?? null;
}

async function moveContacts(
  tx: Tx,
  accountId: string,
  survivorId: string,
  mergedId: string,
): Promise<void> {
  const contacts = await tx
    .select()
    .from(leadContacts)
    .where(and(
      eq(leadContacts.accountId, accountId),
      inArray(leadContacts.leadId, [survivorId, mergedId]),
    ));
  if (contacts.length === 0) return;

  const chosen = new Map<string, string | null>();
  for (const kind of ['phone', 'email']) {
    chosen.set(kind, pickPrimaryContact(contacts, survivorId, kind));
  }
  await tx.update(leadContacts)
    .set({ leadId: survivorId })
    .where(and(
      eq(leadContacts.accountId, accountId),
      eq(leadContacts.leadId, mergedId),
    ));
  for (const [kind, primaryId] of chosen) {
    if (primaryId === null) continue;
    await tx.update(leadContacts)
      .set({ isPrimary: sql`${leadContacts.id} = ${primaryId}::uuid` })
      .where(and(
        eq(leadContacts.accountId, accountId),
        eq(leadContacts.leadId, survivorId),
        eq(leadContacts.kind, kind),
      ));
  }
}

/** On the same property, keep the latest of each time; all other rows move as they are. */
async function moveInterests(
  tx: Tx,
  accountId: string,
  survivorId: string,
  mergedId: string,
  now: Date,
): Promise<void> {
  const rows = await tx
    .select()
    .from(leadInterests)
    .where(and(
      eq(leadInterests.accountId, accountId),
      inArray(leadInterests.leadId, [survivorId, mergedId]),
    ));
  const mergedRows = rows.filter((row) => row.leadId === mergedId);
  if (mergedRows.length === 0) return;
  const survivorByProperty = new Map(
    rows.filter((row) => row.leadId === survivorId).map((row) => [row.propertyId, row]),
  );

  await tx.delete(leadInterests)
    .where(and(eq(leadInterests.accountId, accountId), eq(leadInterests.leadId, mergedId)));
  for (const row of mergedRows) {
    const existing = survivorByProperty.get(row.propertyId);
    if (!existing) {
      await tx.insert(leadInterests).values({
        accountId,
        leadId: survivorId,
        propertyId: row.propertyId,
        interestedAt: row.interestedAt,
        offeredAt: row.offeredAt,
        createdAt: row.createdAt,
        updatedAt: now,
      });
      continue;
    }
    const interestedAt = laterDate(existing.interestedAt, row.interestedAt);
    const offeredAt = laterDate(existing.offeredAt, row.offeredAt);
    if (interestedAt !== existing.interestedAt || offeredAt !== existing.offeredAt) {
      await tx.update(leadInterests)
        .set({ interestedAt, offeredAt, updatedAt: now })
        .where(and(
          eq(leadInterests.accountId, accountId),
          eq(leadInterests.leadId, survivorId),
          eq(leadInterests.propertyId, row.propertyId),
        ));
    }
  }
}

async function mergeSessions(
  tx: Tx,
  accountId: string,
  survivorId: string,
  mergedId: string,
  sessions: Array<typeof conversations.$inferSelect>,
  now: Date,
): Promise<void> {
  const survivorSession = sessions.find((session) => session.leadId === survivorId);
  const mergedSession = sessions.find((session) => session.leadId === mergedId);
  if (!mergedSession) return;
  if (!survivorSession) {
    await tx.update(conversations)
      .set({ leadId: survivorId, updatedAt: now })
      .where(and(
        eq(conversations.id, mergedSession.id),
        eq(conversations.accountId, accountId),
      ));
    return;
  }

  await tx.update(messages)
    .set({ conversationId: survivorSession.id })
    .where(and(
      eq(messages.accountId, accountId),
      eq(messages.conversationId, mergedSession.id),
    ));
  await tx.update(conversationMemories)
    .set({ conversationId: survivorSession.id })
    .where(and(
      eq(conversationMemories.accountId, accountId),
      eq(conversationMemories.conversationId, mergedSession.id),
    ));

  const note = survivorSession.handoffNote === null
    ? { handoffNote: mergedSession.handoffNote, handoffNoteAt: mergedSession.handoffNoteAt }
    : mergedSession.handoffNote === null
      || (survivorSession.handoffNoteAt?.getTime() ?? 0) >= (mergedSession.handoffNoteAt?.getTime() ?? 0)
      ? { handoffNote: survivorSession.handoffNote, handoffNoteAt: survivorSession.handoffNoteAt }
      : { handoffNote: mergedSession.handoffNote, handoffNoteAt: mergedSession.handoffNoteAt };

  await tx.update(conversations)
    .set({
      leadAddress: survivorSession.leadAddress ?? mergedSession.leadAddress,
      meta: mergeConversationMeta(survivorSession.meta, mergedSession.meta),
      tags: joinedTags(survivorSession.tags, mergedSession.tags),
      lastInboundAt: laterDate(survivorSession.lastInboundAt, mergedSession.lastInboundAt),
      optOutRequestedAt: laterDate(survivorSession.optOutRequestedAt, mergedSession.optOutRequestedAt),
      listening: survivorSession.listening || mergedSession.listening,
      ...note,
      updatedAt: now,
    })
    .where(and(
      eq(conversations.id, survivorSession.id),
      eq(conversations.accountId, accountId),
    ));
  await tx.delete(conversations)
    .where(and(
      eq(conversations.id, mergedSession.id),
      eq(conversations.accountId, accountId),
    ));
}

export const leadMergeHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadMerge.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;
  const now = new Date();

  // Both leads in id order, then their sessions; never the account row
  // (booking locks account then lead, and pickPin locks lead then account).
  if (parsed.lead_id === parsed.merged_lead_id) {
    throw new CommandError('invalid_input', 'same lead');
  }
  const survivorId = parsed.lead_id;
  const mergedId = await resolveLeadId(tx, accountId, parsed.merged_lead_id);
  if (mergedId === survivorId) {
    return { output: { lead_id: survivorId }, events: [] };
  }

  const locked = await tx
    .select()
    .from(leads)
    .where(and(
      eq(leads.accountId, accountId),
      inArray(leads.id, [survivorId, mergedId]),
    ))
    .orderBy(leads.id)
    .for('update');
  if (locked.length !== 2) throw new CommandError('invalid_input', 'lead not found');
  const survivor = locked.find((lead) => lead.id === survivorId)!;
  const merged = locked.find((lead) => lead.id === mergedId)!;
  const sessions = await tx
    .select()
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      inArray(conversations.leadId, [survivorId, mergedId]),
    ))
    .orderBy(conversations.id)
    .for('update');

  if (hasLiveRun(survivor, now) || hasLiveRun(merged, now)) {
    throw new CommandError('conflict', 'assistant run active');
  }
  const futureVisits = await tx
    .select({ leadId: activities.leadId })
    .from(activities)
    .where(and(
      eq(activities.accountId, accountId),
      inArray(activities.leadId, [survivorId, mergedId]),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
      gt(activities.startsAt, now),
    ));
  const visitLeadIds = new Set(futureVisits.map((row) => row.leadId));
  if (visitLeadIds.has(survivorId) && visitLeadIds.has(mergedId)) {
    throw new CommandError('conflict', 'both leads have a future visit');
  }

  const survivorHasRef = survivor.refSource !== null || survivor.refId !== null;
  const refSource = survivorHasRef ? survivor.refSource : merged.refSource;
  const refId = survivorHasRef ? survivor.refId : merged.refId;
  const metadata = fillRecord(survivor.metadata, merged.metadata);
  assertMetadataSize(metadata);

  await tx.update(leads)
    .set({
      name: survivor.name ?? merged.name,
      playbook: survivor.playbook ?? merged.playbook,
      agentName: survivor.agentName ?? merged.agentName,
      anchorPropertyId: survivor.anchorPropertyId ?? merged.anchorPropertyId,
      language: survivor.language ?? merged.language,
      timezone: survivor.timezone ?? merged.timezone,
      // The scope is one setting: tags of one lead never mix with the property of the other.
      ...(survivor.scopeTags.length > 0 || survivor.scopePropertyId !== null
        ? {}
        : { scopeTags: merged.scopeTags, scopePropertyId: merged.scopePropertyId }),
      context: survivor.context ?? merged.context,
      qualification: fillRecord(asRecord(survivor.qualification), asRecord(merged.qualification)) as typeof leads.$inferInsert.qualification,
      metadata,
      refSource,
      refId,
      assistantState: mostRestrictive(survivor.assistantState, merged.assistantState),
      replyUntil: laterDate(survivor.replyUntil, merged.replyUntil),
      updatedAt: now,
    })
    .where(and(eq(leads.id, survivorId), eq(leads.accountId, accountId)));

  const stageEvents: EmittedEvent[] = [];
  const survivorStage = survivor.stage;
  const mergedStage = merged.stage;
  if (
    survivorStage in OPEN_STAGE_RANK
    && mergedStage in OPEN_STAGE_RANK
    && OPEN_STAGE_RANK[mergedStage]! > OPEN_STAGE_RANK[survivorStage]!
  ) {
    stageEvents.push(...await moveLeadStage(tx, {
      accountId,
      leadId: survivorId,
      from: survivorStage as Stage,
      to: mergedStage as Stage,
      now,
    }));
  }

  await moveContacts(tx, accountId, survivorId, mergedId);
  await moveInterests(tx, accountId, survivorId, mergedId, now);
  await tx.update(leadInquiries)
    .set({ leadId: survivorId })
    .where(and(eq(leadInquiries.accountId, accountId), eq(leadInquiries.leadId, mergedId)));
  await tx.update(leadInquiries)
    .set({
      conflictLeadIds: sql`array_replace(${leadInquiries.conflictLeadIds}, ${mergedId}::uuid, ${survivorId}::uuid)`,
    })
    .where(and(
      eq(leadInquiries.accountId, accountId),
      sql`${mergedId}::uuid = any(${leadInquiries.conflictLeadIds})`,
    ));
  await tx.update(leadExternalRefs)
    .set({ leadId: survivorId })
    .where(and(eq(leadExternalRefs.accountId, accountId), eq(leadExternalRefs.leadId, mergedId)));
  await tx.update(activities)
    .set({ leadId: survivorId })
    .where(and(eq(activities.accountId, accountId), eq(activities.leadId, mergedId)));
  await tx.update(leadLog)
    .set({ leadId: survivorId })
    .where(and(eq(leadLog.accountId, accountId), eq(leadLog.leadId, mergedId)));
  await tx.update(leadQuestions)
    .set({ leadId: survivorId })
    .where(and(eq(leadQuestions.accountId, accountId), eq(leadQuestions.leadId, mergedId)));
  await tx.update(inboundRecords)
    .set({ leadId: survivorId })
    .where(and(eq(inboundRecords.accountId, accountId), eq(inboundRecords.leadId, mergedId)));
  await mergeSessions(tx, accountId, survivorId, mergedId, sessions, now);

  await tx.update(leadMerges)
    .set({ leadId: survivorId })
    .where(and(eq(leadMerges.accountId, accountId), eq(leadMerges.leadId, mergedId)));
  await tx.delete(leads)
    .where(and(eq(leads.id, mergedId), eq(leads.accountId, accountId)));
  await tx.insert(leadMerges).values({
    accountId,
    mergedLeadId: mergedId,
    leadId: survivorId,
    createdAt: now,
  });

  return {
    output: { lead_id: survivorId },
    events: [
      {
        type: 'temari.lead.merged.v1',
        accountId,
        subject: `lead/${survivorId}`,
        data: {
          lead_id: survivorId,
          merged_lead_id: mergedId,
          ref_source: refSource,
          ref_id: refId,
        },
      },
      ...stageEvents,
    ],
  };
};
