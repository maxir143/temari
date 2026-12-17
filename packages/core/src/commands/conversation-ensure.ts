import { conversationEnsure } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Creates and pins the lead session if absent. A second call returns the same id. */
export const conversationEnsureHandler: Handler = async (tx, input, ctx) => {
  const parsed = conversationEnsure.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: 'internal',
  });
  return { output: { conversation_id: session.id }, events: [] };
};
