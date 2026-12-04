import { messageDispatch } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** One atomic claim: only the transaction that moves queued -> sending may send. */
export const messageDispatchHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageDispatch.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [candidate] = await tx
    .select({ assistantState: leads.assistantState })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .innerJoin(leads, eq(conversations.leadId, leads.id))
    .where(and(
      eq(messages.id, parsed.message_id),
      eq(messages.accountId, ctx.accountId),
      eq(leads.accountId, ctx.accountId),
    ))
    .limit(1);
  if (candidate?.assistantState === 'opted_out') {
    await tx.update(messages)
      .set({ status: 'failed', error: 'lead opted out', updatedAt: new Date() })
      .where(and(
        eq(messages.id, parsed.message_id),
        eq(messages.accountId, ctx.accountId),
        eq(messages.status, 'queued'),
      ));
    return { output: { claimed: false }, events: [] };
  }

  const [claimed] = await tx.update(messages)
    .set({ status: 'sending', updatedAt: new Date() })
    .where(and(
      eq(messages.id, parsed.message_id),
      eq(messages.accountId, ctx.accountId),
      eq(messages.status, 'queued'),
    ))
    .returning({ id: messages.id });

  return { output: { claimed: Boolean(claimed) }, events: [] };
};
