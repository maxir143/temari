import { knowledgeList, knowledgeSearch } from '@temari/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { knowledgeNotes } from '../db/schema.ts';
import { encodeCursor, requireCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ updated_at: z.iso.datetime(), id: z.uuid() });

export const knowledgeListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = knowledgeList.input.parse(input);
  const filters = [eq(knowledgeNotes.accountId, ctx.accountId)];
  if (parsed.topic !== undefined) filters.push(eq(knowledgeNotes.topic, parsed.topic));
  if (parsed.cursor) {
    const cursor = requireCursor(Cursor, parsed.cursor);
    filters.push(sql`(${knowledgeNotes.updatedAt}, ${knowledgeNotes.id}) < (
      ${cursor.updated_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx.select({
    id: knowledgeNotes.id,
    title: knowledgeNotes.title,
    body: knowledgeNotes.body,
    topic: knowledgeNotes.topic,
    updatedAt: knowledgeNotes.updatedAt,
    cursorUpdatedAt: sql<string>`to_char(${knowledgeNotes.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  }).from(knowledgeNotes)
    .where(and(...filters))
    .orderBy(desc(knowledgeNotes.updatedAt), desc(knowledgeNotes.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    notes: page.map((row) => ({
      note_id: row.id,
      title: row.title,
      body: row.body,
      topic: row.topic,
      updated_at: row.updatedAt.toISOString(),
    })),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ updated_at: last.cursorUpdatedAt, id: last.id })
      : null,
  };
};

export const knowledgeSearchHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = knowledgeSearch.input.parse(input);
  const tokens = parsed.text.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (tokens.length === 0) return { notes: [] };

  const words = tokens.join(' | ');
  // shortcut: no FTS index, per-account tables are small; add GIN or embeddings when misses or latency show up.
  const document = sql`to_tsvector('spanish',
    translate(lower(${knowledgeNotes.title}), 'áéíóúüñ', 'aeiouun') || ' ' ||
    translate(lower(${knowledgeNotes.body}), 'áéíóúüñ', 'aeiouun'))`;
  const query = sql`to_tsquery('spanish',
    translate(lower(${words}), 'áéíóúüñ', 'aeiouun'))`;

  const filters = [
    eq(knowledgeNotes.accountId, ctx.accountId),
    sql`${document} @@ ${query}`,
  ];
  if (parsed.topic !== undefined) filters.push(eq(knowledgeNotes.topic, parsed.topic));

  const rows = await tx.select({
    id: knowledgeNotes.id,
    title: knowledgeNotes.title,
    body: knowledgeNotes.body,
    topic: knowledgeNotes.topic,
    rank: sql<number>`ts_rank(${document}, ${query})`,
  }).from(knowledgeNotes)
    .where(and(...filters))
    .orderBy(sql`ts_rank(${document}, ${query}) desc`, desc(knowledgeNotes.updatedAt))
    .limit(parsed.limit);

  return {
    notes: rows.map((row) => ({
      note_id: row.id,
      title: row.title,
      body: row.body,
      topic: row.topic,
    })),
  };
};
