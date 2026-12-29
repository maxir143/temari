import { eventFailedList } from '@temari/contracts';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { outbox } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { decodeCursor, encodeCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ created_at: z.iso.datetime(), id: z.uuid() });

export const eventFailedListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = eventFailedList.input.parse(input);
  const filters: SQL[] = [eq(outbox.accountId, ctx.accountId), eq(outbox.status, 'failed')];
  if (parsed.cursor) {
    const cursor = decodeCursor(Cursor, parsed.cursor);
    if (!cursor) throw new CommandError('invalid_input', 'invalid cursor');
    filters.push(sql`(${outbox.createdAt}, ${outbox.id}) < (
      ${cursor.created_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx
    .select({
      id: outbox.id,
      type: outbox.type,
      subject: outbox.subject,
      lane: outbox.lane,
      attempts: outbox.attempts,
      lastError: outbox.lastError,
      createdAt: outbox.createdAt,
      // Date.toISOString() has ms precision; the column has µs (same cursor rule as lead.list).
      cursorCreatedAt: sql<string>`to_char(${outbox.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(outbox)
    .where(and(...filters))
    .orderBy(desc(outbox.createdAt), desc(outbox.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      event_id: row.id,
      type: row.type,
      subject: row.subject,
      lane: row.lane,
      attempts: row.attempts,
      last_error: row.lastError?.slice(0, 200) ?? null,
      created_at: row.createdAt.toISOString(),
    })),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ created_at: last.cursorCreatedAt, id: last.id })
      : null,
  };
};
