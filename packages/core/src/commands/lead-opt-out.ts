import { leadOptOut, leadOptedOutV1 } from '@temari/contracts';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const OPT_OUT_ACTORS = leadOptedOutV1.data.shape.by.options;
type OptOutActor = (typeof OPT_OUT_ACTORS)[number];

export const leadOptOutHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadOptOut.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(OPT_OUT_ACTORS as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');

  const [lead] = await tx
    .select({ id: leads.id, refSource: leads.refSource, refId: leads.refId })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  const now = new Date();
  await tx.update(leads)
    .set({ assistantState: 'opted_out', updatedAt: now })
    .where(eq(leads.id, lead.id));
  await tx.update(conversations)
    .set({ optOutRequestedAt: null, updatedAt: now })
    .where(and(
      eq(conversations.accountId, ctx.accountId),
      eq(conversations.leadId, lead.id),
      isNotNull(conversations.optOutRequestedAt),
    ));
  await tx.update(messages)
    .set({ status: 'failed', error: 'lead opted out', updatedAt: now })
    .where(and(
      eq(messages.accountId, ctx.accountId),
      eq(messages.status, 'queued'),
      inArray(
        messages.conversationId,
        tx.select({ id: conversations.id })
          .from(conversations)
          .where(and(
            eq(conversations.accountId, ctx.accountId),
            eq(conversations.leadId, lead.id),
          )),
      ),
    ));

  return {
    output: { lead_id: lead.id },
    events: [{
      type: 'temari.lead.opted_out.v1',
      accountId: ctx.accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        ref_source: lead.refSource,
        ref_id: lead.refId,
        by: ctx.actor.type as OptOutActor,
      },
    }],
  };
};
