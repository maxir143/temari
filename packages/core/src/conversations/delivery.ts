import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { conversations, leads, messages } from '../db/schema.ts';
import { withAccount, type Tx } from '../db/scope.ts';

export type OutboundDelivery = {
  message: { id: string; channel: string; body: string; status: string };
  conversation: { id: string; channel: string };
};

/** What a sender needs from storage to deliver one stored message: the body and the route. */
export async function loadOutboundDelivery(
  db: Db,
  accountId: string,
  messageId: string,
): Promise<OutboundDelivery | null> {
  // Tenant-scoped read: RLS hides messages from an unscoped session, so the
  // worker's raw connection would see nothing and the reply would queue forever.
  return withAccount(db, accountId, async (tx) => loadWithinTenant(tx, accountId, messageId));
}

async function loadWithinTenant(
  tx: Tx,
  accountId: string,
  messageId: string,
): Promise<OutboundDelivery | null> {
  const [row] = await tx
    .select({
      messageId: messages.id,
      channel: messages.channel,
      body: messages.body,
      status: messages.status,
      conversationId: conversations.id,
      conversationChannel: conversations.channel,
    })
    .from(messages)
    .innerJoin(conversations, and(
      eq(conversations.id, messages.conversationId),
      eq(conversations.accountId, messages.accountId),
    ))
    .where(and(eq(messages.id, messageId), eq(messages.accountId, accountId)))
    .limit(1);
  if (!row) return null;

  return {
    message: {
      id: row.messageId,
      channel: row.channel,
      body: row.body,
      status: row.status,
    },
    conversation: { id: row.conversationId, channel: row.conversationChannel },
  };
}

/**
 * Why a claim answered what it did. `opted_out` is distinct because the caller must
 * still record the failure: a silent skip would leave the message queued forever.
 */
export type OutboundClaim = 'claimed' | 'denied' | 'opted_out';

/**
 * The dispatch claim: one transaction decides who may call the sender. A cancelled
 * (failed, opted-out) message loses here, so a send the lead cancelled never happens.
 */
export async function claimOutboundDelivery(
  db: Db,
  accountId: string,
  messageId: string,
): Promise<OutboundClaim> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({
        status: messages.status,
        sentBy: messages.sentBy,
        assistantState: leads.assistantState,
        optOutRequestedAt: conversations.optOutRequestedAt,
      })
      .from(messages)
      .innerJoin(conversations, and(
        eq(conversations.id, messages.conversationId),
        eq(conversations.accountId, messages.accountId),
      ))
      .innerJoin(leads, and(
        eq(leads.id, conversations.leadId),
        eq(leads.accountId, messages.accountId),
      ))
      .where(and(eq(messages.id, messageId), eq(messages.accountId, accountId)))
      .limit(1)
      // Lock order: the message row only, never the lead or the conversation. This claim
      // takes no other row, so it cannot form a cycle with `message.reply` or
      // `lead.opt_out`, which hold the lead first; the queued message is what serializes.
      .for('update', { of: [messages] });
    if (!row || row.status !== 'queued') return 'denied';
    // The same gate `message.reply` applies, re-checked inside the claim: a final opt-out
    // blocks every sender, an open intent only the assistant (a human may still answer).
    if (row.assistantState === 'opted_out') return 'opted_out';
    if (row.optOutRequestedAt && row.sentBy.type === 'assistant') return 'opted_out';

    await tx.update(messages)
      .set({ status: 'sending', updatedAt: new Date() })
      .where(and(eq(messages.id, messageId), eq(messages.accountId, accountId)));
    return 'claimed';
  });
}

/** A retryable failure proved the provider did not accept it: hand the claim back. */
export async function releaseOutboundClaim(
  db: Db,
  accountId: string,
  messageId: string,
): Promise<void> {
  await withAccount(db, accountId, (tx) => tx.update(messages)
    .set({ status: 'queued', updatedAt: new Date() })
    .where(and(
      eq(messages.id, messageId),
      eq(messages.accountId, accountId),
      eq(messages.status, 'sending'),
    )));
}
