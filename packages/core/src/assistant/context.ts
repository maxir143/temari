import type { Actor, MessageMeta } from '@temari/contracts';
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  accounts, connections, conversations, leadContacts, leads, messages,
} from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

export type AssistantContact = { kind: string; value: string };
export type AssistantConversation = {
  id: string;
  channel: string;
  connectionId: string;
  leadAddress: string;
  lastInboundAt: Date | null;
  optOutRequestedAt: Date | null;
};
export type AssistantMessage = {
  id: string;
  conversationId: string;
  direction: string;
  body: string;
  status: string;
  createdAt: Date;
  sentBy: Actor;
  meta: MessageMeta;
};
export type AssistantContext = {
  lead: {
    id: string;
    name: string | null;
    stage: string;
    assistantState: string;
    qualification: Record<string, unknown>;
  };
  contacts: AssistantContact[];
  conversations: AssistantConversation[];
  messages: AssistantMessage[];
};

/** Counts real replies, not the display slice returned to build the prompt. */
export async function countRecentAssistantReplies(
  db: Db,
  accountId: string,
  leadId: string,
  since: Date,
): Promise<number> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(and(
        eq(messages.accountId, accountId),
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
        eq(messages.direction, 'outbound'),
        sql`${messages.sentBy}->>'type' = 'assistant'`,
        gte(messages.createdAt, since),
      ));
    return row?.count ?? 0;
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Everything the model needs for one lead, read under the account scope. */
export async function loadAssistantContext(
  db: Db,
  accountId: string,
  leadId: string,
): Promise<AssistantContext | null> {
  return withAccount(db, accountId, async (tx) => {
    const [lead] = await tx
      .select({
        id: leads.id,
        name: leads.name,
        stage: leads.stage,
        assistantState: leads.assistantState,
        attributes: leads.attributes,
      })
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
      .limit(1);
    if (!lead) return null;

    const [contacts, conversationsForLead] = await Promise.all([
      tx.select({ kind: leadContacts.kind, value: leadContacts.value })
        .from(leadContacts)
        .where(and(
          eq(leadContacts.accountId, accountId),
          eq(leadContacts.leadId, leadId),
        ))
        .orderBy(asc(leadContacts.createdAt), asc(leadContacts.id)),
      tx.select({
        id: conversations.id,
        channel: conversations.channel,
        connectionId: conversations.connectionId,
        leadAddress: conversations.leadAddress,
        lastInboundAt: conversations.lastInboundAt,
        optOutRequestedAt: conversations.optOutRequestedAt,
      })
        .from(conversations)
        .where(and(
          eq(conversations.accountId, accountId),
          eq(conversations.leadId, leadId),
        ))
        .orderBy(asc(conversations.createdAt), asc(conversations.id)),
    ]);

    const conversationIds = conversationsForLead.map((conversation) => conversation.id);
    let messagesForLead: AssistantMessage[] = [];
    if (conversationIds.length > 0) {
      const recent = await tx
        .select({
          id: messages.id,
          conversationId: messages.conversationId,
          direction: messages.direction,
          body: messages.body,
          status: messages.status,
          createdAt: messages.createdAt,
          sentBy: messages.sentBy,
          meta: messages.meta,
        })
        .from(messages)
        .where(and(
          eq(messages.accountId, accountId),
          inArray(messages.conversationId, conversationIds),
        ))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(20);
      messagesForLead = recent.reverse();
    }

    return {
      lead: {
        id: lead.id,
        name: lead.name,
        stage: lead.stage,
        assistantState: lead.assistantState,
        qualification: asRecord(asRecord(lead.attributes).qualification),
      },
      contacts,
      conversations: conversationsForLead,
      messages: messagesForLead,
    };
  });
}

export type AssistantChannel = {
  connectionId: string;
  source: 'twilio' | 'gmail' | 'outlook' | 'simulated';
};
export type AssistantChannels = {
  country: 'MX' | 'ES';
  channels: AssistantChannel[];
};

/** Active messaging connections and the account country, read under the tenant scope. */
export async function findAssistantChannels(
  db: Db,
  accountId: string,
): Promise<AssistantChannels | null> {
  return withAccount(db, accountId, async (tx) => {
    const [account] = await tx
      .select({ country: accounts.country })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (!account) return null;

    const rows = await tx
      .select({ connectionId: connections.id, source: connections.source })
      .from(connections)
      .where(and(
        eq(connections.accountId, accountId),
        eq(connections.status, 'active'),
        inArray(connections.source, ['twilio', 'gmail', 'outlook', 'simulated']),
      ))
      .orderBy(asc(connections.createdAt), asc(connections.id));

    return {
      country: account.country as 'MX' | 'ES',
      channels: rows as AssistantChannel[],
    };
  });
}
