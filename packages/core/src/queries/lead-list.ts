import { leadList } from '@temari/contracts';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { decodeCursor, encodeCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ updated_at: z.iso.datetime(), id: z.uuid() });

/** Backslash is the escape character, so a literal % or _ in q stays literal. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, '\\$&')}%`;
}

function primaryContact(kind: 'phone' | 'email', alias: string) {
  // Outer references are table-qualified: unqualified id/account_id would bind
  // to the inner lead_contacts row instead of the lead being projected.
  return sql<string | null>`
    (select c.value from "lead_contacts" c
      where c.account_id = leads.account_id and c.lead_id = leads.id
        and c.kind = ${kind} and c.is_primary
      order by c.created_at, c.id
      limit 1)
  `.as(alias);
}

// One correlated subquery per lead, executed in SQL — never one round trip per row.
const lastMessage = sql<{
  body: string;
  direction: 'inbound' | 'outbound';
  actor_type: 'assistant' | 'api_key' | 'operator' | 'system' | 'integration';
  created_at: string;
} | null>`
  (select jsonb_build_object(
      'body', left(m.body, 200),
      'direction', m.direction,
      'actor_type', m.sent_by->>'type',
      'created_at', to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    )
    from "messages" m
    where m.account_id = leads.account_id
      and m.conversation_id in (
        select c.id from "conversations" c
        where c.account_id = leads.account_id and c.lead_id = leads.id
      )
    order by m.created_at desc, m.id desc
    limit 1)
`.as('last_message');

// One session per lead (unique account + lead), so one row feeds the tags.
const conversationTags = sql<string[]>`
  coalesce((select c.tags from "conversations" c
    where c.account_id = leads.account_id and c.lead_id = leads.id
    limit 1), '{}')
`.as('tags');

export const leadListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = leadList.input.parse(input);
  const filters: SQL[] = [eq(leads.accountId, ctx.accountId)];

  if (parsed.stage) filters.push(eq(leads.stage, parsed.stage));
  if (parsed.assistant_state) filters.push(eq(leads.assistantState, parsed.assistant_state));
  if (parsed.attention === 'handoff') {
    filters.push(eq(leads.assistantState, 'handoff'));
  } else if (parsed.attention === 'opt_out_requested') {
    filters.push(sql`exists (
      select 1 from "conversations" c
      where c.account_id = leads.account_id and c.lead_id = leads.id
        and c.opt_out_requested_at is not null
    )`);
  }
  if (parsed.tag) {
    filters.push(sql`exists (
      select 1 from "conversations" c
      where c.account_id = leads.account_id and c.lead_id = leads.id
        and ${parsed.tag} = any(c.tags)
    )`);
  }
  if (parsed.ref_source) {
    const refIdFilter = parsed.ref_id
      ? sql` and r.external_id = ${parsed.ref_id}`
      : sql.empty();
    filters.push(sql`exists (
      select 1 from "lead_external_refs" r
      where r.account_id = leads.account_id and r.lead_id = leads.id
        and r.source = ${parsed.ref_source}
        ${refIdFilter}
    )`);
  }
  if (parsed.q) {
    const pattern = likePattern(parsed.q);
    filters.push(sql`(
      leads.name ilike ${pattern} escape '\\'
      or exists (
        select 1 from "lead_contacts" c
        where c.account_id = leads.account_id and c.lead_id = leads.id
          and c.value ilike ${pattern} escape '\\'
      )
    )`);
  }
  if (parsed.cursor) {
    const cursor = decodeCursor(Cursor, parsed.cursor);
    if (!cursor) throw new CommandError('invalid_input', 'invalid cursor');
    filters.push(sql`(leads.updated_at, leads.id) < (
      ${cursor.updated_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx
    .select({
      id: leads.id,
      name: leads.name,
      stage: leads.stage,
      assistantState: leads.assistantState,
      primaryPhone: primaryContact('phone', 'primary_phone'),
      primaryEmail: primaryContact('email', 'primary_email'),
      refSource: leads.refSource,
      refId: leads.refId,
      metadata: leads.metadata,
      tags: conversationTags,
      lastMessage,
      updatedAt: leads.updatedAt,
      createdAt: leads.createdAt,
      // Date.toISOString() has ms precision; the column has µs. A cursor built
      // from ms would skip rows sharing that millisecond on the next page.
      cursorUpdatedAt: sql<string>`to_char(${leads.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(leads)
    .where(and(...filters))
    .orderBy(desc(leads.updatedAt), desc(leads.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      id: row.id,
      name: row.name,
      stage: row.stage,
      assistant_state: row.assistantState,
      primary_phone: row.primaryPhone,
      primary_email: row.primaryEmail,
      ref_source: row.refSource,
      ref_id: row.refId,
      ...(parsed.include_metadata ? { metadata: row.metadata } : {}),
      tags: row.tags,
      last_message: row.lastMessage,
      updated_at: row.updatedAt.toISOString(),
      created_at: row.createdAt.toISOString(),
    })),
    next_cursor: rows.length > page.length && last
      ? encodeCursor({ updated_at: last.cursorUpdatedAt, id: last.id })
      : null,
  };
};
