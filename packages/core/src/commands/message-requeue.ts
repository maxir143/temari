import { messageRequeue } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Retry path for a transient provider failure: only a claimed message can be requeued. */
export const messageRequeueHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageRequeue.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [requeued] = await tx.update(messages)
    .set({ status: 'queued', updatedAt: new Date() })
    .where(and(
      eq(messages.id, parsed.message_id),
      eq(messages.accountId, ctx.accountId),
      eq(messages.status, 'sending'),
    ))
    .returning({ id: messages.id });

  return { output: { requeued: Boolean(requeued) }, events: [] };
};
