import { leadMessages } from '@temari/contracts';
import { and, asc, desc, eq, ilike, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { conversations, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { decodeCursor, encodeCursor } from './cursor.ts';
import { likePattern } from './lead-list.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ created_at: z.iso.datetime(), id: z.uuid() });

export const leadMessagesHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = leadMessages.input.parse(input);
  const leadConversations = tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, ctx.accountId),
      eq(conversations.leadId, parsed.lead_id),
    ));

  const conversationRows = await tx
    .select({
      id: conversations.id,
      channel: conversations.channel,
      service: conversations.service,
      address: conversations.leadAddress,
      lastInboundAt: conversations.lastInboundAt,
    })
    .from(conversations)
    .where(and(
      eq(conversations.accountId, ctx.accountId),
      eq(conversations.leadId, parsed.lead_id),
    ))
    .orderBy(asc(conversations.createdAt), asc(conversations.id));

  const filters: SQL[] = [
    eq(messages.accountId, ctx.accountId),
    inArray(messages.conversationId, leadConversations),
  ];
  if (parsed.channel) filters.push(eq(messages.channel, parsed.channel));
  if (parsed.service) filters.push(eq(messages.service, parsed.service));
  // Compared as the original string: Date has ms precision, the column has µs.
  if (parsed.since) filters.push(sql`${messages.createdAt} >= ${parsed.since}::timestamptz`);
  if (parsed.search) {
    filters.push(sql`${messages.body} ilike ${likePattern(parsed.search)} escape '\\'`);
  }
  if (parsed.cursor) {
    const cursor = decodeCursor(Cursor, parsed.cursor);
    if (!cursor) throw new CommandError('invalid_input', 'invalid cursor');
    filters.push(sql`(${messages.createdAt}, ${messages.id}) < (
      ${cursor.created_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx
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
      category: messages.category,
      sentBy: messages.sentBy,
      refSource: messages.refSource,
      refId: messages.refId,
      metadata: messages.metadata,
      createdAt: messages.createdAt,
      // Date.toISOString() has ms precision; the column has µs. A cursor built
      // from ms would skip rows sharing that millisecond on the next page.
      cursorCreatedAt: sql<string>`to_char(${messages.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(messages)
    .where(and(...filters))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    conversations: conversationRows.map((conversation) => ({
      id: conversation.id,
      channel: conversation.channel,
      service: conversation.service,
      address: conversation.address,
      last_inbound_at: conversation.lastInboundAt?.toISOString() ?? null,
    })),
    messages: page.map((message) => ({
      id: message.id,
      conversation_id: message.conversationId,
      direction: message.direction,
      channel: message.channel,
      service: message.service,
      body: message.body,
      attachments: message.attachments,
      status: message.status,
      logged: message.logged,
      category: message.category,
      ...(message.sentBy?.type ? { actor_type: message.sentBy.type } : {}),
      ref_source: message.refSource,
      ref_id: message.refId,
      ...(parsed.include_metadata ? { metadata: message.metadata } : {}),
      created_at: message.createdAt.toISOString(),
    })),
    next_cursor: rows.length > page.length && last
      ? encodeCursor({ created_at: last.cursorCreatedAt, id: last.id })
      : null,
  };
};
