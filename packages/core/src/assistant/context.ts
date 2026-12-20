import type { Actor, MessageMeta } from '@temari/contracts';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  accounts, activities, conversationMemories, conversations, leadContacts, leads, messages,
} from '../db/schema.ts';
import { withAccount, type Tx } from '../db/scope.ts';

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
  timezone: string;
  lead: {
    id: string;
    name: string | null;
    stage: string;
    assistantState: string;
    qualification: Record<string, unknown>;
    context: string | null;
  };
  contacts: AssistantContact[];
  conversations: AssistantConversation[];
  messages: AssistantMessage[];
  /** All rows ever stored for the lead, failed outbounds included. The window in
   * `messages` is filtered and limited, so it cannot drive placeholder decisions. */
  storedMessageCount: number;
  /** Compacted durable facts, oldest first. Empty until the first turn is compacted. */
  memory: string[];
  /** Any stored non-failed assistant outbound message on the whole lead thread. */
  greeted: boolean;
  /** Direction of the first stored message on the whole thread; null before any. */
  startedBy: 'assistant' | 'lead' | null;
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

/** Newest inbound message and whether the thread already answers it. Reads the
 * stored thread, so reply dedupe never depends on the model's message window. */
async function readReplyDedupe(
  tx: Tx,
  accountId: string,
  leadId: string,
): Promise<{
  newestInbound: { id: string; createdAt: Date } | null;
  answered: boolean;
  newestMessageId: string | null;
  assistantAnswerId: string | null;
  newestAssistantOutboundId: string | null;
}> {
  const conversationIds = tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, leadId),
    ));
  // Every message counts as newest, failed included, because a follow-up chain is
  // anchored by message id and a failed delivery is not a chain stop; the anchor
  // must stay the reference instead of making the step look stale.
  const [newestMessage] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const newestMessageId = newestMessage?.id ?? null;
  const [newestInbound] = await tx
    .select({ id: messages.id, createdAt: messages.createdAt })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.direction, 'inbound'),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const [newestAssistantOutbound] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.direction, 'outbound'),
      ne(messages.status, 'failed'),
      sql`${messages.sentBy}->>'type' = 'assistant'`,
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const newestAssistantOutboundId = newestAssistantOutbound?.id ?? null;
  if (!newestInbound) {
    return {
      newestInbound: null,
      answered: false,
      newestMessageId,
      assistantAnswerId: null,
      newestAssistantOutboundId,
    };
  }
  // A reply that points at the inbound, or a person answering after it.
  const [answer] = await tx
    .select({ id: messages.id, sentBy: messages.sentBy })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.direction, 'outbound'),
      ne(messages.status, 'failed'),
      or(
        sql`${messages.meta}->>'reply_to_message_id' = ${newestInbound.id}`,
        and(
          sql`${messages.sentBy}->>'type' in ('user', 'api_key')`,
          gt(messages.createdAt, newestInbound.createdAt),
        ),
      ),
    ))
    .limit(1);
  const assistantAnswerId = answer !== undefined && asRecord(answer.sentBy).type === 'assistant'
    ? answer.id
    : null;
  return { newestInbound, answered: answer !== undefined, newestMessageId, assistantAnswerId, newestAssistantOutboundId };
}

/** Account-scoped appointment read for reminder checks. */
export async function loadAppointment(
  db: Db,
  accountId: string,
  activityId: string,
): Promise<{
  id: string;
  leadId: string;
  kind: string;
  status: string;
  startsAt: Date;
} | null> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({
        id: activities.id,
        leadId: activities.leadId,
        kind: activities.kind,
        status: activities.status,
        startsAt: activities.startsAt,
      })
      .from(activities)
      .where(and(eq(activities.id, activityId), eq(activities.accountId, accountId)))
      .limit(1);
    return row ?? null;
  });
}

/**
 * Runs `fn` in the transaction that re-checks the appointment, holding the row
 * lock so a concurrent `appointment.cancel` commits before the check or after
 * the send - never between them. `fn` runs only if the activity is a scheduled
 * appointment of this lead.
 */
export async function withScheduledAppointment<T>(
  db: Db,
  accountId: string,
  leadId: string,
  activityId: string,
  fn: (tx: Tx, startsAt: Date) => Promise<T>,
): Promise<T | undefined> {
  return withAccount(db, accountId, async (tx) => {
    const [appointment] = await tx
      .select({ id: activities.id, startsAt: activities.startsAt })
      .from(activities)
      .where(and(
        eq(activities.id, activityId),
        eq(activities.accountId, accountId),
        eq(activities.leadId, leadId),
        eq(activities.kind, 'appointment'),
        eq(activities.status, 'scheduled'),
      ))
      .limit(1)
      .for('update');
    if (!appointment) return undefined;
    return fn(tx, appointment.startsAt);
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
  return withAccount(db, accountId, (tx) => readContext(tx, accountId, leadId, options));
}

/**
 * One turn's read: the model context and the reply dedupe in a single snapshot, so
 * an inbound that commits mid-run is neither deduped against by a reply that never
 * saw it nor missing from the history that reply was built on.
 */
export type AssistantTurn = {
  context: AssistantContext;
  newestInbound: { id: string; createdAt: Date } | null;
  answered: boolean;
  newestMessageId: string | null;
  assistantAnswerId: string | null;
  newestAssistantOutboundId: string | null;
};

export async function loadAssistantTurn(
  db: Db,
  accountId: string,
  leadId: string,
  options: { messageLimit?: number } = {},
): Promise<AssistantTurn | null> {
  return withAccount(db, accountId, async (tx) => {
    const context = await readContext(tx, accountId, leadId, options);
    if (!context) return null;
    const dedupe = await readReplyDedupe(tx, accountId, leadId);
    return { context, ...dedupe };
  }, { isolationLevel: 'repeatable read' });
}

async function readContext(
  tx: Tx,
  accountId: string,
  leadId: string,
  options: { messageLimit?: number } = {},
): Promise<AssistantContext | null> {
  const [lead] = await tx
    .select({
      id: leads.id,
      name: leads.name,
      stage: leads.stage,
      assistantState: leads.assistantState,
      attributes: leads.attributes,
      context: leads.context,
    })
    .from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) return null;
  const [account] = await tx
    .select({ timezone: accounts.timezone })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) return null;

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
  let storedMessageCount = 0;
  let greeted = false;
  let startedBy: 'assistant' | 'lead' | null = null;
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
        // Failed outbounds are dropped in SQL, before the limit: a window full of
        // failures would otherwise push the unanswered inbound out of the context.
        or(eq(messages.direction, 'inbound'), ne(messages.status, 'failed')),
      ))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(options.messageLimit ?? 20);
    messagesForLead = recent.reverse();
    // Stored count stays unfiltered: the continuation placeholder must fire even
    // when every stored row is a failed outbound.
    const [stored] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
      ));
    storedMessageCount = stored?.count ?? 0;

    const [firstMessage] = await tx
      .select({ direction: messages.direction })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
      ))
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .limit(1);
    startedBy = firstMessage?.direction === 'inbound'
      ? 'lead'
      : firstMessage?.direction === 'outbound' ? 'assistant' : null;
    const [assistantOutbound] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        eq(messages.direction, 'outbound'),
        ne(messages.status, 'failed'),
        sql`${messages.sentBy}->>'type' = 'assistant'`,
      ))
      .limit(1);
    greeted = assistantOutbound !== undefined;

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
    timezone: account.timezone,
    lead: {
      id: lead.id,
      name: lead.name,
      stage: lead.stage,
      assistantState: lead.assistantState,
      qualification: asRecord(asRecord(lead.attributes).qualification),
      context: lead.context,
    },
    contacts,
    conversations: conversationsForLead,
    messages: messagesForLead,
    storedMessageCount,
    memory,
    greeted,
    startedBy,
  };
}
