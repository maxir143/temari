import { conversationTag } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { loadOrCreateSession } from '../conversations/conversation.ts';
import { conversations, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['assistant', 'api_key', 'operator'] as const;

/** Marks the lead's conversation with a complaint or legal tag; re-tagging keeps one. */
export const conversationTagHandler: Handler = async (tx, input, ctx) => {
  const parsed = conversationTag.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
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
  if (session.tags.includes(parsed.tag)) {
    return { output: { tags: session.tags }, events: [] };
  }
  const tags = [...session.tags, parsed.tag];
  await tx.update(conversations)
    .set({ tags, updatedAt: new Date() })
    .where(eq(conversations.id, session.id));
  return { output: { tags }, events: [] };
};
