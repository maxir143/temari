import type { Actor, MessageMeta } from '@temari/contracts';
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  activities, conversationMemories, conversations, leadContacts, leads, messages,
} from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

export type AssistantContact = { kind: string; value: string };
export type AssistantConversation = {
  id: string;
  channel: string;
  connectionId: string | null;
  leadAddress: string | null;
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
  /** Compacted durable facts, oldest first. Empty until the first turn is compacted. */
  memory: string[];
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

/** Scheduled appointments per agent in [from, to), for load-spreading picks. */
export async function countScheduledVisitsByUser(
  db: Db,
  accountId: string,
  from: Date,
  to: Date,
): Promise<Record<string, number>> {
  return withAccount(db, accountId, async (tx) => {
    const rows = await tx
      .select({ userId: activities.userId, visits: sql<number>`count(*)::int` })
      .from(activities)
      .where(and(
        eq(activities.accountId, accountId),
        eq(activities.kind, 'appointment'),
        eq(activities.status, 'scheduled'),
        gte(activities.startsAt, from),
        lt(activities.startsAt, to),
        isNotNull(activities.userId),
      ))
      .groupBy(activities.userId);
    return Object.fromEntries(rows.map((row) => [row.userId, row.visits]));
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
  options: { messageLimit?: number } = {},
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
    let memory: string[] = [];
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
        .limit(options.messageLimit ?? 20);
      messagesForLead = recent.reverse();

      const fragments = await tx
        .select({ text: conversationMemories.text })
        .from(conversationMemories)
        .where(and(
          eq(conversationMemories.accountId, accountId),
          inArray(conversationMemories.conversationId, conversationIds),
        ))
        .orderBy(desc(conversationMemories.createdAt), desc(conversationMemories.id))
        .limit(50);
      memory = fragments.reverse().map((fragment) => fragment.text);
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
      memory,
    };
  });
}
