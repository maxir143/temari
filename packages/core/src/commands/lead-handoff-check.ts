import { leadHandoffCheck } from '@temari/contracts';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { activities, conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['system'];

/**
 * Due check of one handoff. A person answered when they sent a message (a human send
 * has no `category`; `message.log` rows of a person are stored the same way) or logged
 * an activity (a call, a visit) after `handed_off_at`. Nothing is sent to the lead and
 * the lead's state never changes.
 */
export const leadHandoffCheckHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadHandoffCheck.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({
      id: leads.id,
      assistantState: leads.assistantState,
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  // A purged lead has no check left to run.
  if (!lead) return { output: { emitted: false }, events: [] };

  const handedOffAt = new Date(parsed.handed_off_at);
  const [answer] = await tx
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(
      eq(messages.accountId, accountId),
      eq(conversations.leadId, lead.id),
      eq(messages.direction, 'outbound'),
      isNull(messages.category),
      sql`${messages.sentBy}->>'type' in ('api_key', 'operator')`,
      gt(messages.createdAt, handedOffAt),
    ))
    .limit(1);
  const [logged] = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(and(
      eq(activities.accountId, accountId),
      eq(activities.leadId, lead.id),
      sql`${activities.createdBy}->>'type' in ('api_key', 'operator')`,
      gt(activities.createdAt, handedOffAt),
    ))
    .limit(1);

  // Only a lead still in handoff, with no person answer since, is reported.
  if (lead.assistantState !== 'handoff' || answer || logged) {
    return { output: { emitted: false }, events: [] };
  }
  return {
    output: { emitted: true },
    events: [{
      type: 'temari.lead.handoff_unanswered.v1',
      accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        ref_source: lead.refSource,
        ref_id: lead.refId,
        reason: parsed.reason,
        handed_off_at: parsed.handed_off_at,
      },
    }],
  };
};
