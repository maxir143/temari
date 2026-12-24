import { messageTyping } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversations } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;
const TYPING_TTL_MS = 10_000;

export const messageTypingHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageTyping.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  // No session means nothing to hold; the host signal is still accepted.
  const typingUntil = parsed.state === 'stopped' ? null : new Date(Date.now() + TYPING_TTL_MS);
  await tx
    .update(conversations)
    .set({ typingUntil })
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, parsed.lead_id),
    ));
  return { output: {}, events: [] };
};
