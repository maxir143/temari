import { conversationListenSet } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { conversations, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

/** Sets the listening flag on a lead's session; only a lead already in handoff listens. */
export const conversationListenSetHandler: Handler = async (tx, input, ctx) => {
  const parsed = conversationListenSet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) {
    throw new CommandError('forbidden');
  }
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({ id: leads.id, assistantState: leads.assistantState })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');
  if (lead.assistantState !== 'handoff') throw new CommandError('invalid_input', 'lead not in handoff');

  const session = await loadOrCreateSession(tx, {
    accountId,
    leadId: lead.id,
    channel: 'internal',
  });
  await tx.update(conversations)
    .set({ listening: parsed.listening, updatedAt: new Date() })
    .where(eq(conversations.id, session.id));

  return { output: { listening: parsed.listening }, events: [] };
};
