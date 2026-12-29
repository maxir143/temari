import { messageReact } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';
import { lockMessageTarget } from './message-edit.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

/** Sets the lead's reaction on a message. Never a reply, a stage move or a yes to anything. */
export const messageReactHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReact.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const { message } = await lockMessageTarget(tx, accountId, parsed);
  const at = parsed.occurred_at === undefined ? new Date() : new Date(parsed.occurred_at);
  // A late event must not bring back a set that a newer one already replaced.
  if (message.reaction !== null && at.getTime() < new Date(message.reaction.at).getTime()) {
    return { output: { message_id: message.id, applied: false }, events: [] };
  }
  // An empty list is stored too, so a late older event cannot restore the old set.
  await tx.update(messages)
    .set({ reaction: { emojis: parsed.emojis, at: at.toISOString() } })
    .where(and(eq(messages.id, message.id), eq(messages.accountId, accountId)));
  return { output: { message_id: message.id, applied: true }, events: [] };
};
