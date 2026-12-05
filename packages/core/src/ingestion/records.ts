import { and, desc, eq, sql } from 'drizzle-orm';
import type { MessageMeta } from '@temari/contracts';
import type { Db } from '../db/client.ts';
import { accounts, conversations, inboundRecords, leadContacts, messages } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { normalizeEmail } from '../leads/normalize.ts';
import { z } from 'zod';

export type InboundRecord = typeof inboundRecords.$inferSelect;

/** Read a raw record under the tenant scope; the worker must not see other accounts' payloads. */
export async function loadInboundRecord(
  db: Db,
  accountId: string,
  inboundRecordId: string,
): Promise<InboundRecord | null> {
  return withAccount(db, accountId, async (tx) => {
    const [record] = await tx
      .select()
      .from(inboundRecords)
      .where(and(
        eq(inboundRecords.id, inboundRecordId),
        eq(inboundRecords.accountId, accountId),
      ))
      .limit(1);
    return record ?? null;
  });
}

export type OutboundMessage = {
  message: typeof messages.$inferSelect;
  conversation: typeof conversations.$inferSelect;
  country: string;
};

/** The outbound message and its conversation, read under the tenant scope. */
export async function loadOutboundMessage(
  db: Db,
  accountId: string,
  messageId: string,
  conversationId: string,
): Promise<OutboundMessage | null> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ message: messages, conversation: conversations, country: accounts.country })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .innerJoin(accounts, eq(accounts.id, messages.accountId))
      .where(and(
        eq(messages.id, messageId),
        eq(messages.accountId, accountId),
        eq(conversations.id, conversationId),
      ))
      .limit(1);
    return row ?? null;
  });
}

/**
 * Privacy gate for mailbox polling: only an existing lead contact may become a message.
 * Unknown senders are never stored, mapped or logged.
 */
export async function findLeadIdByEmail(
  db: Db,
  accountId: string,
  email: string,
): Promise<string | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ leadId: leadContacts.leadId })
      .from(leadContacts)
      .where(and(
        eq(leadContacts.accountId, accountId),
        eq(leadContacts.kind, 'email'),
        eq(leadContacts.value, normalized),
      ))
      .limit(1);
    return row?.leadId ?? null;
  });
}

/** Header receipts of the last inbound email, used to build a threaded reply. */
export async function loadLastInboundMeta(
  db: Db,
  accountId: string,
  conversationId: string,
): Promise<MessageMeta> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ meta: messages.meta })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        eq(messages.conversationId, conversationId),
        eq(messages.direction, 'inbound'),
        sql`${messages.meta}->>'message_id_header' is not null`,
      ))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    return row?.meta ?? {};
  });
}

/** Find an account's message by the provider's status callback id. */
export async function findMessageByProviderId(
  db: Db,
  accountId: string,
  providerMessageId: string,
): Promise<{ messageId: string; conversationId: string } | null> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ messageId: messages.id, conversationId: messages.conversationId })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        eq(messages.providerMessageId, providerMessageId),
      ))
      .limit(1);
    return row ?? null;
  });
}

/**
 * Status callbacks can arrive before we store a provider message id, so our own
 * id wins when present. Both lookups stay tenant-scoped and only match the
 * channels the caller allows.
 */
export async function findMessageForStatusCallback(
  db: Db,
  accountId: string,
  messageId: string | null,
  providerMessageId: string,
  channels: readonly string[],
): Promise<string | null> {
  if (messageId && z.uuid().safeParse(messageId).success) {
    const byId = await withAccount(db, accountId, async (tx) => {
      const [row] = await tx
        .select({ id: messages.id, conversationId: messages.conversationId })
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.accountId, accountId)))
        .limit(1);
      if (!row) return null;
      const [conversation] = await tx
        .select({ channel: conversations.channel })
        .from(conversations)
        .where(and(
          eq(conversations.id, row.conversationId),
          eq(conversations.accountId, accountId),
        ))
        .limit(1);
      return conversation && channels.includes(conversation.channel) ? row.id : null;
    });
    if (byId) return byId;
  }

  const byProviderId = await findMessageByProviderId(db, accountId, providerMessageId);
  if (!byProviderId) return null;
  return withAccount(db, accountId, async (tx) => {
    const [conversation] = await tx
      .select({ channel: conversations.channel })
      .from(conversations)
      .where(and(
        eq(conversations.id, byProviderId.conversationId),
        eq(conversations.accountId, accountId),
      ))
      .limit(1);
    return conversation && channels.includes(conversation.channel) ? byProviderId.messageId : null;
  });
}
