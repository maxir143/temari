import { messageDelete } from '@temari/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import { messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';
import { lockMessageTarget } from './message-edit.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

/**
 * Marks a message deleted once. The text, versions, attachments, reaction and status stay:
 * the mark only tells the assistant the lead no longer stands behind the words. A pending
 * opt-out intent stays too; only a person clears it. No event and no run.
 */
export const messageDeleteHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageDelete.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const { message } = await lockMessageTarget(tx, accountId, parsed);
  if (message.deletedAt !== null) return { output: { message_id: message.id, deleted: false }, events: [] };
  const at = parsed.occurred_at === undefined ? new Date() : new Date(parsed.occurred_at);
  await tx.update(messages)
    .set({ deletedAt: at, updatedAt: new Date() })
    .where(and(eq(messages.id, message.id), eq(messages.accountId, accountId), isNull(messages.deletedAt)));
  return { output: { message_id: message.id, deleted: true }, events: [] };
};
