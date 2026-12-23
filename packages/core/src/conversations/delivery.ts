import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { conversations, messages } from '../db/schema.ts';
import { withAccount, type Tx } from '../db/scope.ts';

export type OutboundDelivery = {
  message: { id: string; channel: string; service: string | null; body: string; status: string };
  conversation: { id: string; channel: string; service: string | null };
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
      service: messages.service,
      body: messages.body,
      status: messages.status,
      conversationId: conversations.id,
      conversationChannel: conversations.channel,
      conversationService: conversations.service,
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
      service: row.service,
      body: row.body,
      status: row.status,
    },
    conversation: {
      id: row.conversationId,
      channel: row.conversationChannel,
      service: row.conversationService,
    },
  };
}
