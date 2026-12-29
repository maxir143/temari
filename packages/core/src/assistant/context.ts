import type { Actor, FirstContact, LeadLogCategory, MediaLink, MessageMeta, ReplyTo } from '@temari/contracts';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  accounts, activities, assistantConfigs, conversationMemories, conversations, leadContacts, leadInterests, leadLog,
  leadQuestions, leads, messages, properties,
} from '../db/schema.ts';
import { calendarOf, pinnedCalendar } from '../calendar.ts';
import { withAccount, type Tx } from '../db/scope.ts';
import { effectivePlaceLateralSql } from '../inventory/property.ts';
import { inventoryScopeSql, loadInventoryScope } from '../inventory/scope.ts';
import { publicPlace } from './hints.ts';
import { resolveResponseTimezone } from './response-timezone.ts';

export type AssistantContact = { kind: string; value: string };
export type AssistantConversation = {
  id: string;
  channel: string;
  leadAddress: string | null;
  lastInboundAt: Date | null;
  optOutRequestedAt: Date | null;
  listening: boolean;
  tags: string[];
};
export type AssistantMessage = {
  id: string;
  conversationId: string;
  direction: string;
  channel: string;
  service: string | null;
  body: string;
  attachments: MediaLink[];
  status: string;
  logged: boolean;
  createdAt: Date;
  sentBy: Actor;
  meta: MessageMeta;
  /** Current version number: 1 for a message never edited. */
  version: number;
  /** Set when the lead deleted the message: the text stays, the assistant reads it as deleted. */
  deletedAt: Date | null;
  /** The message this one answers; `from` is null when the target is not in the lead's thread. */
  replyTo: { messageId: string | null; from: 'lead' | 'assistant' | 'team' | null; text: string | null } | null;
};
export type AssistantContext = {
  /** The account zone; the calendar and send-gate paths read it. */
  timezone: string;
  /** The zone hours are written in for this chat: chat, agent, calendar, then account. */
  responseTimezone: string;
  firstContact: FirstContact;
  lead: {
    id: string;
    name: string | null;
    agentName: string | null;
    stage: string;
    assistantState: string;
    qualification: Record<string, unknown>;
    context: string | null;
    anchorPropertyId: string | null;
    /** The lead's stored language; null until the lead or the host sets one. */
    language?: 'es' | 'en' | null;
    /** The lead's stored IANA zone; null until the lead or the host sets one. */
    timezone?: string | null;
  };
  contacts: AssistantContact[];
  conversations: AssistantConversation[];
  messages: AssistantMessage[];
  /** Five newest non-empty reactions of the lead's thread, oldest first, any age of target. */
  reactions: Array<{ emojis: string[]; at: Date; from: 'lead' | 'assistant' | 'team'; text: string }>;
  /** All rows ever stored for the lead, failed outbounds included. The window in
   * `messages` is filtered and limited, so it cannot drive placeholder decisions. */
  storedMessageCount: number;
  /** Compacted durable facts, oldest first. Empty until the first turn is compacted. */
  memory: string[];
  /** Any stored non-failed assistant outbound message on the whole lead thread. */
  greeted: boolean;
  /** Direction of the first stored message on the whole thread; null before any. */
  startedBy: 'assistant' | 'lead' | null;
  /** Five newest done call activities, newest first. */
  calls: Array<{
    startedAt: Date;
    direction: 'inbound' | 'outbound';
    performedBy: string | null;
    durationSeconds: number | null;
    note: string | null;
  }>;
  /** Upcoming scheduled visits of the lead, soonest first. */
  visits: Array<{
    activityId: string;
    startsAt: Date;
    propertyId: string | null;
    propertyName: string | null;
  }>;
  /** Newest five property interests by the later of the two times. */
  interests: Array<{
    property_id: string;
    name: string;
    place: string | null;
    active: boolean;
    interested: boolean;
    offered: boolean;
  }>;
  /** Newest five past or cancelled visits with their result. */
  pastVisits: Array<{
    startsAt: Date;
    propertyId: string | null;
    propertyName: string | null;
    result: 'held' | 'no_show' | 'cancelled' | 'unknown';
  }>;
  /** Lead log entries per category: count and newest date only, never their contents. */
  log: Array<{
    category: LeadLogCategory;
    count: number;
    newestAt: Date;
  }>;
  /** Five newest answered open questions, newest answer first: text only, no ids. */
  answers: Array<{
    missing: string;
    answer: string;
    propertyName: string | null;
  }>;
};

type ReplyTargetRow = {
  id: string;
  refSource: string | null;
  refId: string | null;
  direction: string;
  sentBy: Actor;
  body: string;
  attachments: MediaLink[];
};

function sideOf(row: { direction: string; sentBy: Actor }): 'lead' | 'assistant' | 'team' {
  if (row.direction === 'inbound') return 'lead';
  return row.sentBy.type === 'assistant' ? 'assistant' : 'team';
}

/** The body, or the media texts joined when the body is empty; null when neither exists. */
function messageText(row: { body: string; attachments: MediaLink[] }): string | null {
  if (row.body.length > 0) return row.body;
  const texts = row.attachments.flatMap((link) => (link.text === undefined ? [] : [link.text]));
  return texts.length > 0 ? texts.join(' ') : null;
}

function sameTarget(reply: ReplyTo, row: ReplyTargetRow): boolean {
  return reply.message_id !== undefined
    ? row.id === reply.message_id
    : row.refSource === reply.ref_source && row.refId === reply.ref_id;
}

/**
 * Targets of the window's replies: the window holds most of them; one extra read in the
 * lead's own conversations finds the rest, and is skipped when there are none.
 */
async function readReplyTargets(
  tx: Tx,
  accountId: string,
  conversationIds: string[],
  window: Array<ReplyTargetRow & { meta: MessageMeta }>,
): Promise<ReplyTargetRow[]> {
  const missing = window.flatMap((row) => row.meta.reply_to ?? [])
    .filter((reply) => !window.some((row) => sameTarget(reply, row)));
  if (missing.length === 0) return window;
  const extra = await tx
    .select({
      id: messages.id,
      refSource: messages.refSource,
      refId: messages.refId,
      direction: messages.direction,
      sentBy: messages.sentBy,
      body: messages.body,
      attachments: messages.attachments,
    })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      or(...missing.map((reply) => reply.message_id !== undefined
        ? eq(messages.id, reply.message_id)
        : and(eq(messages.refSource, reply.ref_source ?? ''), eq(messages.refId, reply.ref_id ?? '')))),
    ));
  return [...window, ...extra];
}

function replyToOf(
  reply: ReplyTo | undefined,
  targets: ReplyTargetRow[],
): AssistantMessage['replyTo'] {
  if (reply === undefined) return null;
  const target = targets.find((row) => sameTarget(reply, row));
  if (!target) return { messageId: reply.message_id ?? null, from: null, text: reply.text ?? null };
  return { messageId: target.id, from: sideOf(target), text: messageText(target) };
}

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
        eq(messages.logged, false),
        sql`${messages.sentBy}->>'type' = 'assistant'`,
        gte(messages.createdAt, since),
      ));
    return row?.count ?? 0;
  });
}

/** Counts lead inbound messages in the last window; logged context rows do not count. */
export async function countRecentInboundMessages(
  db: Db,
  accountId: string,
  leadId: string,
  since: Date,
): Promise<number> {
  return withAccount(db, accountId, async (tx) => {
    const conversationIds = tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
      ));
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        eq(messages.direction, 'inbound'),
        eq(messages.logged, false),
        gte(messages.createdAt, since),
      ));
    return row?.count ?? 0;
  });
}

/** Every stored inbound message of the lead as its words (body and voice transcripts), whole thread; used by tool guards. */
export async function loadLeadInboundTexts(
  db: Db,
  accountId: string,
  leadId: string,
): Promise<string[]> {
  return withAccount(db, accountId, async (tx) => {
    const conversationIds = tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
      ));
    const rows = await tx
      .select({ body: messages.body, attachments: messages.attachments })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        eq(messages.direction, 'inbound'),
        isNull(messages.deletedAt),
      ));
    // A voice note's transcript is the lead's own words; a photo's description is not.
    return rows.map((row) => [
      row.body,
      ...row.attachments.flatMap((link) => (link.type === 'audio' && link.text !== undefined ? [link.text] : [])),
    ].filter((text) => text !== '').join(' '));
  });
}

/**
 * An assistant answer to an inbound that is not newer than `createdAt`: it answers that
 * inbound too. The target may be deleted, so the target is read without the deleted filter.
 */
function assistantAnswersEarlier(accountId: string, createdAt: Date) {
  return and(
    sql`${messages.sentBy}->>'type' = 'assistant'`,
    sql`exists (
      select 1 from messages target
      where target.account_id = ${accountId}::uuid
        and target.id::text = ${messages.meta}->>'reply_to_message_id'
        and target.direction = 'inbound'
        and target.created_at >= ${createdAt.toISOString()}::timestamptz
    )`,
  );
}

/** Newest inbound message and whether the thread already answers it. Reads the
 * stored thread, so reply dedupe never depends on the model's message window. */
async function readReplyDedupe(
  tx: Tx,
  accountId: string,
  leadId: string,
): Promise<{
  newestInbound: { id: string; createdAt: Date; channel: string } | null;
  answered: boolean;
  newestMessageId: string | null;
  assistantAnswerId: string | null;
  newestAssistantOutboundId: string | null;
  oldestUnansweredInboundAt: Date | null;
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
      eq(messages.logged, false),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const newestMessageId = newestMessage?.id ?? null;
  const [newestInbound] = await tx
    .select({ id: messages.id, createdAt: messages.createdAt, channel: messages.channel })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.direction, 'inbound'),
      eq(messages.logged, false),
      isNull(messages.deletedAt),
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
      eq(messages.logged, false),
      sql`${messages.sentBy}->>'type' = 'assistant'`,
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const newestAssistantOutboundId = newestAssistantOutbound?.id ?? null;
  const [oldestUnanswered] = await tx
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.direction, 'inbound'),
      eq(messages.logged, false),
      isNull(messages.deletedAt),
      sql`${messages.createdAt} > coalesce((
        select max(case
          when answer.sent_by->>'type' = 'assistant' then target.created_at
          else answer.created_at
        end)
        from messages answer
        left join messages target
          on target.id::text = answer.meta->>'reply_to_message_id'
          and target.account_id = answer.account_id
        where answer.account_id = ${messages.accountId}
          and answer.conversation_id = ${messages.conversationId}
          and answer.direction = 'outbound'
          and answer.status <> 'failed'
          and answer.logged = false
          and (
            (answer.sent_by->>'type' = 'assistant' and target.id is not null)
            or answer.sent_by->>'type' in ('api_key', 'operator')
          )
      ), '-infinity'::timestamptz)`,
    ))
    .orderBy(asc(messages.createdAt), asc(messages.id))
    .limit(1);
  const oldestUnansweredInboundAt = oldestUnanswered?.createdAt ?? null;
  if (!newestInbound) {
    return {
      newestInbound: null,
      answered: false,
      newestMessageId,
      assistantAnswerId: null,
      newestAssistantOutboundId,
      oldestUnansweredInboundAt,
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
      eq(messages.logged, false),
      or(
        sql`${messages.meta}->>'reply_to_message_id' = ${newestInbound.id}`,
        assistantAnswersEarlier(accountId, newestInbound.createdAt),
        and(
          sql`${messages.sentBy}->>'type' in ('api_key', 'operator')`,
          gt(messages.createdAt, newestInbound.createdAt),
        ),
      ),
    ))
    .limit(1);
  const assistantAnswerId = answer !== undefined && asRecord(answer.sentBy).type === 'assistant'
    ? answer.id
    : null;
  return {
    newestInbound,
    answered: answer !== undefined,
    newestMessageId,
    assistantAnswerId,
    newestAssistantOutboundId,
    oldestUnansweredInboundAt,
  };
}

/** Newest stored message of this lead carrying a media link with `url`; any direction or logged. */
export async function findNewestMessageWithMedia(
  db: Db,
  accountId: string,
  leadId: string,
  url: string,
): Promise<{ id: string } | null> {
  return withAccount(db, accountId, async (tx) => {
    const conversationIds = tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
      ));
    const [row] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        sql`exists (
          select 1 from jsonb_array_elements(${messages.attachments}) as link
          where link->>'url' = ${url}
        )`,
      ))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(1);
    return row ?? null;
  });
}

/** Account-scoped appointment read for reminder checks. */
export async function loadAppointment(
  db: Db,
  accountId: string,
  activityId: string,
): Promise<{
  id: string;
  leadId: string | null;
  kind: string;
  status: string;
  startsAt: Date;
  /** Null is the account default calendar. */
  calendarId: string | null;
  /** Timezone of the calendar the visit is booked in; the account's when it has none. */
  calendarTimezone: string;
  mode: string;
  meetingUrl: string | null;
} | null> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({
        id: activities.id,
        leadId: activities.leadId,
        kind: activities.kind,
        status: activities.status,
        startsAt: activities.startsAt,
        calendarId: activities.calendarId,
        mode: activities.mode,
        meetingUrl: activities.meetingUrl,
      })
      .from(activities)
      .where(and(eq(activities.id, activityId), eq(activities.accountId, accountId)))
      .limit(1);
    if (!row) return null;
    const calendar = await calendarOf(tx, accountId, row.calendarId);
    return {
      id: row.id,
      leadId: row.leadId,
      kind: row.kind,
      status: row.status,
      startsAt: row.startsAt,
      calendarId: row.calendarId,
      calendarTimezone: calendar.timezone,
      mode: row.mode,
      meetingUrl: row.meetingUrl,
    };
  });
}

/**
 * Locks account then lead and reports whether the lead is still listening:
 * in `handoff`, stage not trash/discarded, and the session flag on.
 */
export async function lockListeningLead(
  tx: Tx,
  accountId: string,
  leadId: string,
): Promise<boolean> {
  const [account] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1)
    .for('no key update');
  if (!account) return false;
  const [lead] = await tx
    .select({
      id: leads.id,
      stage: leads.stage,
      assistantState: leads.assistantState,
    })
    .from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) return false;
  if (
    lead.assistantState !== 'handoff'
    || lead.stage === 'trash'
    || lead.stage === 'discarded'
  ) return false;
  const [session] = await tx
    .select({ listening: conversations.listening })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, leadId),
    ))
    .limit(1);
  return session?.listening === true;
}

/**
 * Runs `fn` under the account -> lead lock order, passing whether the lead is
 * still listening. Callers decide whether to write; opt-out is the one write
 * that lands whatever the flag says.
 */
export async function withListeningLead<T>(
  db: Db,
  accountId: string,
  leadId: string,
  fn: (tx: Tx, listening: boolean) => Promise<T>,
): Promise<T> {
  return withAccount(db, accountId, async (tx) => {
    const listening = await lockListeningLead(tx, accountId, leadId);
    return fn(tx, listening);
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
    // One lock order across appointment paths: account, lead, activity.
    const [account] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1)
      .for('no key update');
    if (!account) return undefined;
    const [lead] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
      .limit(1)
      .for('update');
    if (!lead) return undefined;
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
  /** Last edit of a lead message; the reply guard compares it. */
  leadEditedAt: Date | null;
  newestInbound: { id: string; createdAt: Date; channel: string } | null;
  answered: boolean;
  newestMessageId: string | null;
  assistantAnswerId: string | null;
  newestAssistantOutboundId: string | null;
  oldestUnansweredInboundAt: Date | null;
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
    const leadEditedAt = await readLeadEditedAt(tx, accountId, leadId);
    return { context, leadEditedAt, ...dedupe };
  }, { isolationLevel: 'repeatable read' });
}

/**
 * An edited message's current version, its current text and the text the assistant's
 * answer saw. The answer is the newest outbound of the lead newer than the message; the old
 * text is the first replaced text whose replacement came after that answer, else the last
 * replaced text. `olderBodies` lists every replaced text, oldest first.
 */
export async function loadEditedMessage(
  db: Db,
  accountId: string,
  messageId: string,
): Promise<{ version: number; body: string; previousBody: string | null; olderBodies: string[] } | null> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({
        body: messages.body,
        versions: messages.versions,
        createdAt: messages.createdAt,
        deletedAt: messages.deletedAt,
        leadId: conversations.leadId,
      })
      .from(messages)
      .innerJoin(conversations, and(
        eq(conversations.id, messages.conversationId),
        eq(conversations.accountId, messages.accountId),
      ))
      .where(and(eq(messages.accountId, accountId), eq(messages.id, messageId)))
      .limit(1);
    // A deleted message has no text the lead stands behind: nothing to edit against.
    if (!row || row.deletedAt !== null) return null;
    const [answer] = await tx
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .innerJoin(conversations, and(
        eq(conversations.id, messages.conversationId),
        eq(conversations.accountId, messages.accountId),
      ))
      .where(and(
        eq(messages.accountId, accountId),
        eq(conversations.leadId, row.leadId),
        eq(messages.direction, 'outbound'),
        eq(messages.logged, false),
        ne(messages.status, 'failed'),
        gt(messages.createdAt, row.createdAt),
      ))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    const versions = row.versions;
    let previousBody: string | null = versions.at(-1)?.body ?? null;
    if (answer !== undefined) {
      const answered = versions.find((version) =>
        new Date(version.at).getTime() > answer.createdAt.getTime());
      if (answered !== undefined) previousBody = answered.body;
    }
    return {
      version: versions.length + 1,
      body: row.body,
      previousBody,
      olderBodies: versions.map((version) => version.body),
    };
  });
}

export type ReplyWatch = {
  newestInbound: { id: string; createdAt: Date; channel: string } | null;
  typingUntil: Date | null;
  /** Last edit of a lead message on any session of the lead; null when never edited. */
  leadEditedAt: Date | null;
  lead: { assistantState: string; stage: string; assistantRunId: string | null };
  /** True when a human or another run already answered the watched inbound. */
  answered: boolean;
  /** True when any session of the lead carries a pending opt-out request. */
  optOutPending: boolean;
};

/** Whether a human or another run already answered `inboundId`. */
async function inboundAnswered(
  tx: Tx,
  accountId: string,
  leadId: string,
  inboundId: string,
): Promise<boolean> {
  const conversationIds = tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, leadId),
    ));
  const [target] = await tx
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.id, inboundId),
      eq(messages.direction, 'inbound'),
    ))
    .limit(1);
  if (!target) return false;
  const [answer] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.direction, 'outbound'),
      ne(messages.status, 'failed'),
      eq(messages.logged, false),
      or(
        sql`${messages.meta}->>'reply_to_message_id' = ${inboundId}`,
        assistantAnswersEarlier(accountId, target.createdAt),
        and(
          sql`${messages.sentBy}->>'type' in ('api_key', 'operator')`,
          gt(messages.createdAt, target.createdAt),
        ),
      ),
    ))
    .limit(1);
  return answer !== undefined;
}

/** Last time an inbound of any session of the lead was edited; null when never. */
async function readLeadEditedAt(tx: Tx, accountId: string, leadId: string): Promise<Date | null> {
  const [row] = await tx
    .select({ at: conversations.leadEditedAt })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, leadId),
      isNotNull(conversations.leadEditedAt),
    ))
    .orderBy(desc(conversations.leadEditedAt))
    .limit(1);
  return row?.at ?? null;
}

/** The small read a holding run polls: newest inbound, typing signal, lead state and lease. */
export async function loadReplyWatch(
  db: Db,
  accountId: string,
  leadId: string,
  inboundId?: string,
): Promise<ReplyWatch> {
  return withAccount(db, accountId, async (tx) => {
    const conversationIds = tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
      ));
    const [newestInbound] = await tx
      .select({ id: messages.id, createdAt: messages.createdAt, channel: messages.channel })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        eq(messages.direction, 'inbound'),
        eq(messages.logged, false),
        isNull(messages.deletedAt),
      ))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(1);
    const [lead] = await tx
      .select({
        assistantState: leads.assistantState,
        stage: leads.stage,
        assistantRunId: leads.assistantRunId,
      })
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
      .limit(1);
    const [session] = await tx
      .select({
        typingUntil: conversations.typingUntil,
        optOutRequestedAt: conversations.optOutRequestedAt,
      })
      .from(conversations)
      .where(and(
        eq(conversations.accountId, accountId),
        eq(conversations.leadId, leadId),
      ))
      .limit(1);
    const watchedInboundId = inboundId ?? newestInbound?.id;
    return {
      newestInbound: newestInbound ?? null,
      typingUntil: session?.typingUntil ?? null,
      leadEditedAt: await readLeadEditedAt(tx, accountId, leadId),
      lead: {
        assistantState: lead?.assistantState ?? 'missing',
        stage: lead?.stage ?? 'trash',
        assistantRunId: lead?.assistantRunId ?? null,
      },
      answered: watchedInboundId === undefined
        ? false
        : await inboundAnswered(tx, accountId, leadId, watchedInboundId),
      optOutPending: session?.optOutRequestedAt !== null && session?.optOutRequestedAt !== undefined,
    };
  });
}

/** Plain read of the takeover facts used right before a tool's command call. */
export async function loadLeadRunState(
  db: Db,
  accountId: string,
  leadId: string,
): Promise<{ assistantState: string; stage: string; assistantRunId: string | null } | null> {
  return withAccount(db, accountId, async (tx) => {
    const [lead] = await tx
      .select({
        assistantState: leads.assistantState,
        stage: leads.stage,
        assistantRunId: leads.assistantRunId,
      })
      .from(leads)
      .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
      .limit(1);
    return lead ?? null;
  });
}

/** In-transaction anchor check for `message.reply`: the reply and follow-up checks share it. */
export async function loadReplyAnchor(
  tx: Tx,
  accountId: string,
  leadId: string,
  options: { inboundId?: string } = {},
): Promise<{
  newestInboundId: string | null;
  newestMessageId: string | null;
  answeredInbound: boolean;
  leadEditedAt: Date | null;
}> {
  const conversationIds = tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, accountId),
      eq(conversations.leadId, leadId),
    ));
  const [newestMessage] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.logged, false),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  const [newestInbound] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(
      eq(messages.accountId, accountId),
      inArray(messages.conversationId, conversationIds),
      eq(messages.direction, 'inbound'),
      eq(messages.logged, false),
      isNull(messages.deletedAt),
    ))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  return {
    newestInboundId: newestInbound?.id ?? null,
    newestMessageId: newestMessage?.id ?? null,
    answeredInbound: options.inboundId === undefined
      ? false
      : await inboundAnswered(tx, accountId, leadId, options.inboundId),
    leadEditedAt: await readLeadEditedAt(tx, accountId, leadId),
  };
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
      agentName: leads.agentName,
      stage: leads.stage,
      assistantState: leads.assistantState,
      qualification: leads.qualification,
      context: leads.context,
      anchorPropertyId: leads.anchorPropertyId,
      language: leads.language,
      timezone: leads.timezone,
    })
    .from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.accountId, accountId)))
    .limit(1);
  if (!lead) return null;
  const [account] = await tx
    .select({ timezone: accounts.timezone, firstContact: accounts.firstContact })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  if (!account) return null;
  const [pin] = await tx
    .select({ timezone: assistantConfigs.timezone })
    .from(conversations)
    .leftJoin(assistantConfigs, eq(conversations.assistantConfigId, assistantConfigs.id))
    .where(and(eq(conversations.accountId, accountId), eq(conversations.leadId, leadId)))
    .limit(1);
  const calendar = await pinnedCalendar(tx, accountId, leadId);
  const scope = await loadInventoryScope(tx, accountId, leadId);
  // An anchor outside the chat's scope is not offered to the model.
  const [anchor] = lead.anchorPropertyId === null ? [] : await tx.select({ id: properties.id })
    .from(properties)
    .where(and(
      eq(properties.id, lead.anchorPropertyId),
      eq(properties.accountId, accountId),
      inventoryScopeSql(scope),
    )).limit(1);

  const callRows = await tx
    .select({
      startedAt: activities.startsAt,
      endsAt: activities.endsAt,
      direction: activities.direction,
      performedBy: activities.performedBy,
      note: activities.note,
    })
    .from(activities)
    .where(and(
      eq(activities.accountId, accountId),
      eq(activities.leadId, leadId),
      eq(activities.kind, 'call'),
      eq(activities.status, 'done'),
      inArray(activities.direction, ['inbound', 'outbound']),
    ))
    .orderBy(desc(activities.startsAt), desc(activities.id))
    .limit(5);
  const calls: AssistantContext['calls'] = callRows.flatMap((call) =>
    call.direction === 'inbound' || call.direction === 'outbound'
      ? [{
          startedAt: call.startedAt,
          direction: call.direction,
          performedBy: call.performedBy,
          durationSeconds: call.endsAt === null
            ? null
            : Math.round((call.endsAt.getTime() - call.startedAt.getTime()) / 1000),
          note: call.note,
        }]
      : []);

  const now = new Date();
  const visitRows = await tx
    .select({
      activityId: activities.id,
      startsAt: activities.startsAt,
      propertyId: activities.propertyId,
      propertyName: properties.name,
    })
    .from(activities)
    .leftJoin(properties, and(
      eq(properties.id, activities.propertyId),
      eq(properties.accountId, accountId),
    ))
    .where(and(
      eq(activities.accountId, accountId),
      eq(activities.leadId, leadId),
      eq(activities.kind, 'appointment'),
      eq(activities.status, 'scheduled'),
      gt(activities.startsAt, now),
    ))
    .orderBy(asc(activities.startsAt), asc(activities.id));
  const visits: AssistantContext['visits'] = visitRows.map((visit) => ({
    activityId: visit.activityId,
    startsAt: visit.startsAt,
    propertyId: visit.propertyId ?? null,
    propertyName: visit.propertyName ?? null,
  }));

  const pastVisitRows = await tx
    .select({
      status: activities.status,
      outcome: activities.outcome,
      startsAt: activities.startsAt,
      propertyId: activities.propertyId,
      propertyName: properties.name,
    })
    .from(activities)
    .leftJoin(properties, and(
      eq(properties.id, activities.propertyId),
      eq(properties.accountId, accountId),
    ))
    .where(and(
      eq(activities.accountId, accountId),
      eq(activities.leadId, leadId),
      eq(activities.kind, 'appointment'),
      or(isNull(activities.propertyId), inventoryScopeSql(scope)),
      or(
        inArray(activities.status, ['done', 'cancelled']),
        and(eq(activities.status, 'scheduled'), lt(activities.startsAt, now)),
      ),
    ))
    .orderBy(desc(activities.startsAt), desc(activities.id))
    .limit(5);
  const pastVisits: AssistantContext['pastVisits'] = pastVisitRows.map((visit) => ({
    startsAt: visit.startsAt,
    propertyId: visit.propertyId ?? null,
    propertyName: visit.propertyName ?? null,
    result: visit.status === 'cancelled'
      ? 'cancelled'
      : visit.status === 'done'
        ? (visit.outcome === 'held' || visit.outcome === 'no_show' ? visit.outcome : 'unknown')
        : 'unknown',
  }));

  const logRows = await tx
    .select({
      category: leadLog.category,
      count: sql<number>`count(*)::int`,
      newestAt: sql<Date>`max(${leadLog.occurredAt})`,
    })
    .from(leadLog)
    .where(and(
      eq(leadLog.accountId, accountId),
      eq(leadLog.leadId, leadId),
    ))
    .groupBy(leadLog.category)
    .orderBy(desc(sql`max(${leadLog.occurredAt})`), asc(leadLog.category));
  const log: AssistantContext['log'] = logRows.map((row) => ({
    category: row.category,
    count: row.count,
    newestAt: new Date(row.newestAt),
  }));

  const interestRows = await tx
    .select({
      propertyId: leadInterests.propertyId,
      name: properties.name,
      neighborhood: sql<string | null>`place.neighborhood`,
      city: sql<string | null>`place.city`,
      active: properties.active,
      interestedAt: leadInterests.interestedAt,
      offeredAt: leadInterests.offeredAt,
    })
    .from(leadInterests)
    .innerJoin(properties, and(
      eq(properties.id, leadInterests.propertyId),
      eq(properties.accountId, accountId),
    ))
    .leftJoinLateral(sql`${effectivePlaceLateralSql()} as place`, sql`true`)
    .where(and(
      eq(leadInterests.accountId, accountId),
      eq(leadInterests.leadId, leadId),
      inventoryScopeSql(scope),
    ))
    .orderBy(
      desc(sql`greatest(coalesce(${leadInterests.interestedAt}, '-infinity'::timestamptz), coalesce(${leadInterests.offeredAt}, '-infinity'::timestamptz))`),
      desc(leadInterests.propertyId),
    )
    .limit(5);
  const answerRows = await tx
    .select({
      missing: leadQuestions.missing,
      answer: leadQuestions.answer,
      propertyName: properties.name,
    })
    .from(leadQuestions)
    .leftJoin(properties, and(
      eq(properties.id, leadQuestions.propertyId),
      eq(properties.accountId, accountId),
      inventoryScopeSql(scope),
    ))
    .where(and(
      eq(leadQuestions.accountId, accountId),
      eq(leadQuestions.leadId, leadId),
      isNotNull(leadQuestions.answeredAt),
    ))
    .orderBy(desc(leadQuestions.answeredAt), desc(leadQuestions.id))
    .limit(5);
  const answers: AssistantContext['answers'] = answerRows.map((row) => ({
    missing: row.missing,
    answer: row.answer ?? '',
    propertyName: row.propertyName ?? null,
  }));

  const interests: AssistantContext['interests'] = interestRows.map((interest) => ({
    property_id: interest.propertyId,
    name: interest.name,
    place: publicPlace(interest.neighborhood, interest.city),
    active: interest.active,
    interested: interest.interestedAt !== null,
    offered: interest.offeredAt !== null,
  }));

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
      leadAddress: conversations.leadAddress,
      lastInboundAt: conversations.lastInboundAt,
      optOutRequestedAt: conversations.optOutRequestedAt,
      listening: conversations.listening,
      tags: conversations.tags,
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
  let reactions: AssistantContext['reactions'] = [];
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
        channel: messages.channel,
        service: messages.service,
        body: messages.body,
        attachments: messages.attachments,
        status: messages.status,
        logged: messages.logged,
        createdAt: messages.createdAt,
        sentBy: messages.sentBy,
        meta: messages.meta,
        versions: messages.versions,
        deletedAt: messages.deletedAt,
        refSource: messages.refSource,
        refId: messages.refId,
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
    const targets = await readReplyTargets(tx, accountId, conversationIds, recent);
    messagesForLead = recent.reverse().map(({ versions, refSource, refId, ...row }) => ({
      ...row,
      version: versions.length + 1,
      replyTo: replyToOf(row.meta.reply_to, targets),
    }));

    const reacted = await tx
      .select({
        direction: messages.direction,
        sentBy: messages.sentBy,
        body: messages.body,
        attachments: messages.attachments,
        reaction: messages.reaction,
      })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        sql`jsonb_array_length(${messages.reaction}->'emojis') > 0`,
        isNull(messages.deletedAt),
      ))
      .orderBy(desc(sql`(${messages.reaction}->>'at')::timestamptz`))
      .limit(5);
    reactions = reacted.reverse().flatMap((row) => row.reaction === null ? [] : [{
      emojis: row.reaction.emojis,
      at: new Date(row.reaction.at),
      from: sideOf(row),
      text: messageText(row) ?? '',
    }]);
    // Stored count ignores logged rows: they are context, not conversation turns.
    const [stored] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        eq(messages.logged, false),
      ));
    storedMessageCount = stored?.count ?? 0;

    const [firstMessage] = await tx
      .select({ direction: messages.direction })
      .from(messages)
      .where(and(
        eq(messages.accountId, accountId),
        inArray(messages.conversationId, conversationIds),
        eq(messages.logged, false),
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
        eq(messages.logged, false),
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
    responseTimezone: resolveResponseTimezone({
      chat: lead.timezone,
      agent: pin?.timezone ?? null,
      calendar: calendar.timezone,
      account: account.timezone,
    }),
    firstContact: account.firstContact,
    lead: {
      id: lead.id,
      name: lead.name,
      agentName: lead.agentName,
      stage: lead.stage,
      assistantState: lead.assistantState,
      qualification: asRecord(lead.qualification),
      context: lead.context,
      anchorPropertyId: anchor?.id ?? null,
      language: lead.language,
      timezone: lead.timezone,
    },
    contacts,
    conversations: conversationsForLead,
    messages: messagesForLead,
    reactions,
    storedMessageCount,
    memory,
    greeted,
    startedBy,
    calls,
    visits,
    interests,
    pastVisits,
    log,
    answers,
  };
}
