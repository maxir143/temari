import { messageDispatch } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** One atomic claim: only the transaction that moves queued -> sending may send. */
export const messageDispatchHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageDispatch.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [candidate] = await tx
    .select({
      assistantState: leads.assistantState,
      stage: leads.stage,
      sentBy: messages.sentBy,
      optOutPending: sql<boolean>`exists (
        select 1 from "conversations" c
        where c.account_id = ${ctx.accountId} and c.lead_id = ${leads.id}
          and c.opt_out_requested_at is not null
      )`,
    })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .innerJoin(leads, eq(conversations.leadId, leads.id))
    .where(and(
      eq(messages.id, parsed.message_id),
      eq(messages.accountId, ctx.accountId),
      eq(leads.accountId, ctx.accountId),
    ))
    .limit(1);
  const assistantSent = (candidate?.sentBy as { type?: string } | null)?.type === 'assistant';
  const assistantOptOut = candidate?.optOutPending && assistantSent;
  const assistantTrash = candidate?.stage === 'trash' && assistantSent;
  if (candidate?.assistantState === 'opted_out' || assistantOptOut || assistantTrash) {
    await tx.update(messages)
      .set({
        status: 'failed',
        error: assistantOptOut
          ? 'opt out pending'
          : assistantTrash ? 'lead trashed' : 'lead opted out',
        updatedAt: new Date(),
      })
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
