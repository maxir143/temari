import { leadReopen } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { moveLeadStage, type Stage } from '../leads/stage.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'];

export const leadReopenHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadReopen.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');

  const [lead] = await tx
    .select({ id: leads.id, stage: leads.stage })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.stage !== 'trash' && lead.stage !== 'discarded') {
    throw new CommandError('invalid_input', 'lead not trashed or discarded');
  }

  const events = await moveLeadStage(tx, {
    accountId: ctx.accountId,
    leadId: lead.id,
    from: lead.stage as Stage,
    to: 'new',
  });
  return { output: { lead_id: lead.id }, events };
};
