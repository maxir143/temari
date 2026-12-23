import { leadOptOutResolve } from '@temari/contracts';
import { and, eq, isNotNull } from 'drizzle-orm';
import { conversations, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'];

export const leadOptOutResolveHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadOptOutResolve.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');

  const [lead] = await tx
    .select({ id: leads.id, refSource: leads.refSource, refId: leads.refId })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  await tx.update(conversations)
    .set({ optOutRequestedAt: null, updatedAt: new Date() })
    .where(and(
      eq(conversations.accountId, ctx.accountId),
      eq(conversations.leadId, lead.id),
      isNotNull(conversations.optOutRequestedAt),
    ));

  return {
    output: { lead_id: lead.id },
    events: [{
      type: 'temari.lead.opt_out_resolved.v1',
      accountId: ctx.accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        ref_source: lead.refSource,
        ref_id: lead.refId,
      },
    }],
  };
};
