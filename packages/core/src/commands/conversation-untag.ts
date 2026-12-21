import { conversationUntag } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversations, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

/** Clears one tag from the lead's conversation; a human confirms the matter is resolved. */
export const conversationUntagHandler: Handler = async (tx, input, ctx) => {
  const parsed = conversationUntag.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  const [session] = await tx
    .select({ id: conversations.id, tags: conversations.tags })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, lead.id),
    ))
    .limit(1)
    .for('update');
  if (!session) return { output: { tags: [] }, events: [] };

  const tags = session.tags.filter((tag) => tag !== parsed.tag);
  if (tags.length !== session.tags.length) {
    await tx.update(conversations)
      .set({ tags, updatedAt: new Date() })
      .where(eq(conversations.id, session.id));
  }
  return { output: { tags }, events: [] };
};
