import { leadPurge } from '@temari/contracts';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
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
} from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'];

/** Hard delete for a data-deletion request. Locks the lead only: an account lock could deadlock with pickPin (lead, then account). */
export const leadPurgeHandler: Handler = async (tx, input, ctx) => {
  const { lead_id: leadId } = leadPurge.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [lead] = await tx.select({ id: leads.id }).from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
    .limit(1).for('update');
  if (!lead) throw new CommandError('not_found', 'lead not found');

  const conversationIds = (await tx.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.accountId, accountId), eq(conversations.leadId, leadId))))
    .map((row) => row.id);
  const messageIds = conversationIds.length === 0 ? [] : (await tx.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.accountId, accountId), inArray(messages.conversationId, conversationIds))))
    .map((row) => row.id);
  const activityIds = (await tx.select({ id: activities.id }).from(activities)
    .where(and(eq(activities.accountId, accountId), eq(activities.leadId, leadId))))
    .map((row) => row.id);

  // Ids are uuids, so one regex matches the subject and any event that carries them, wrapped or not.
  const ids = [leadId, ...conversationIds, ...messageIds, ...activityIds];
  await tx.delete(outbox).where(and(
    eq(outbox.accountId, accountId),
    sql`${outbox.envelope}::text ~ ${ids.join('|')}`,
  ));

  // Questions point at messages, so they go before the messages.
  await tx.delete(leadQuestions).where(and(
    eq(leadQuestions.accountId, accountId),
    or(eq(leadQuestions.leadId, leadId), inArray(leadQuestions.conversationId, conversationIds)),
  ));
  if (conversationIds.length > 0) {
    await tx.delete(conversationMemories).where(and(
      eq(conversationMemories.accountId, accountId),
      inArray(conversationMemories.conversationId, conversationIds),
    ));
    await tx.delete(messages).where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
    ));
  }
  await tx.delete(conversations).where(and(
    eq(conversations.accountId, accountId),
    eq(conversations.leadId, leadId),
  ));
  await tx.delete(activities).where(and(
    eq(activities.accountId, accountId),
    eq(activities.leadId, leadId),
  ));
  await tx.delete(leadMerges).where(and(
    eq(leadMerges.accountId, accountId),
    or(eq(leadMerges.leadId, leadId), eq(leadMerges.mergedLeadId, leadId)),
  ));
  await tx.delete(leadContacts).where(and(
    eq(leadContacts.accountId, accountId),
    eq(leadContacts.leadId, leadId),
  ));
  await tx.delete(leadInquiries).where(and(
    eq(leadInquiries.accountId, accountId),
    eq(leadInquiries.leadId, leadId),
  ));
  await tx.update(leadInquiries)
    .set({ conflictLeadIds: sql`array_remove(${leadInquiries.conflictLeadIds}, ${leadId}::uuid)` })
    .where(and(
      eq(leadInquiries.accountId, accountId),
      sql`${leadId}::uuid = any(${leadInquiries.conflictLeadIds})`,
    ));
  await tx.delete(leadExternalRefs).where(and(
    eq(leadExternalRefs.accountId, accountId),
    eq(leadExternalRefs.leadId, leadId),
  ));
  await tx.delete(leadInterests).where(and(
    eq(leadInterests.accountId, accountId),
    eq(leadInterests.leadId, leadId),
  ));
  await tx.delete(leadLog).where(and(
    eq(leadLog.accountId, accountId),
    eq(leadLog.leadId, leadId),
  ));

  // The row stays for import counts; personal data goes. dedup_key is a hash of the row, so it goes too.
  await tx.update(inboundRecords).set({
    leadId: null,
    payload: {},
    transformed: null,
    loadErrors: null,
    reason: null,
    dedupKey: sql`'purged/' || ${inboundRecords.id}::text`,
  }).where(and(
    eq(inboundRecords.accountId, accountId),
    eq(inboundRecords.leadId, leadId),
  ));

  await tx.delete(leads).where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)));

  return { output: { lead_id: leadId, purged: true }, events: [] };
};
