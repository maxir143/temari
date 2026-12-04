import { leadMessages } from '@temari/contracts';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { conversations, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ created_at: z.iso.datetime(), id: z.uuid() });

function decodeCursor(raw: string): z.infer<typeof Cursor> | null {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function encodeMessagesCursor(value: { created_at: string; id: string }): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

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
      connectionId: conversations.connectionId,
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
  if (parsed.cursor) {
    const cursor = decodeCursor(parsed.cursor);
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
      body: messages.body,
      status: messages.status,
      sentBy: messages.sentBy,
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
      connection_id: conversation.connectionId,
      address: conversation.address,
      last_inbound_at: conversation.lastInboundAt?.toISOString() ?? null,
    })),
    messages: page.map((message) => ({
      id: message.id,
      conversation_id: message.conversationId,
      direction: message.direction,
      body: message.body,
      status: message.status,
      ...(message.sentBy?.type ? { actor_type: message.sentBy.type } : {}),
      created_at: message.createdAt.toISOString(),
    })),
    next_cursor: rows.length > page.length && last
      ? encodeMessagesCursor({ created_at: last.cursorCreatedAt, id: last.id })
      : null,
  };
};
