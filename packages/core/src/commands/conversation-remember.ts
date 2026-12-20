import { conversationRemember } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversationMemories, conversations } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator', 'assistant', 'system'];

/** Appends durable facts to the session. A repeated fragment stores nothing twice. */
export const conversationRememberHandler: Handler = async (tx, input, ctx) => {
  const parsed = conversationRemember.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [session] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, parsed.lead_id),
    ))
    .limit(1);
  if (!session) throw new CommandError('invalid_input', 'lead has no conversation');

  const stored = await tx
    .select({ text: conversationMemories.text })
    .from(conversationMemories)
    .where(and(
      eq(conversationMemories.accountId, accountId),
      eq(conversationMemories.conversationId, session.id),
    ));
  const known = new Set(stored.map((row) => row.text));
  const fresh = [...new Set(parsed.fragments)].filter((fragment) => !known.has(fragment));
  if (fresh.length > 0) {
    await tx.insert(conversationMemories).values(fresh.map((text) => ({
      id: newId(),
      accountId,
      conversationId: session.id,
      text,
    })));
  }

  return { output: { stored: fresh.length }, events: [] };
};
