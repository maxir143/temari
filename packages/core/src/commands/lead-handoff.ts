import { leadHandoff } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator', 'assistant'];

export const leadHandoffHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadHandoff.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');

  const [lead] = await tx
    .select({
      id: leads.id,
      assistantState: leads.assistantState,
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.assistantState === 'opted_out') {
    throw new CommandError('invalid_input', 'lead opted out');
  }
  // A repeated handoff changes nothing and emits nothing.
  if (lead.assistantState === 'handoff') {
    return { output: { lead_id: lead.id }, events: [] };
  }

  await tx.update(leads)
    .set({ assistantState: 'handoff', updatedAt: new Date() })
    .where(eq(leads.id, lead.id));

  return {
    output: { lead_id: lead.id },
    events: [{
      type: 'temari.lead.handed_off.v1',
      accountId: ctx.accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        ref_source: lead.refSource,
        ref_id: lead.refId,
        reason: parsed.reason,
      },
    }],
  };
};
