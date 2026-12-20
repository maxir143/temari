import { projectGet, projectList } from '@temari/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { projects, properties } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { encodeCursor, requireCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ updated_at: z.iso.datetime(), id: z.uuid() });

const readFields = (row: {
  id: string; name: string; description: string | null; developerName: string | null;
  refSource: string | null; refId: string | null; metadata: Record<string, unknown>;
  createdAt: Date; updatedAt: Date;
}, includeMetadata: boolean) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  developer_name: row.developerName,
  ref_source: row.refSource,
  ref_id: row.refId,
  ...(includeMetadata ? { metadata: row.metadata } : {}),
  created_at: row.createdAt.toISOString(),
  updated_at: row.updatedAt.toISOString(),
});

export const projectGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = projectGet.input.parse(input);
  const [row] = await tx.select().from(projects).where(and(
    eq(projects.id, parsed.project_id),
    eq(projects.accountId, ctx.accountId),
  )).limit(1);
  if (!row) throw new CommandError('not_found', 'project_not_found');

  const [members] = await tx.select({ count: sql<number>`count(*)::int` })
    .from(properties)
    .where(and(eq(properties.accountId, ctx.accountId), eq(properties.projectId, row.id)));
  return {
    ...readFields(row, parsed.include_metadata === true),
    member_count: members?.count ?? 0,
  };
};

export const projectListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = projectList.input.parse(input);
  const where = [eq(projects.accountId, ctx.accountId)];
  if (parsed.cursor) {
    const cursor = requireCursor(Cursor, parsed.cursor);
    where.push(sql`(projects.updated_at, projects.id) < (
      ${cursor.updated_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx.select({
    id: projects.id,
    name: projects.name,
    description: projects.description,
    developerName: projects.developerName,
    refSource: projects.refSource,
    refId: projects.refId,
    metadata: projects.metadata,
    createdAt: projects.createdAt,
    updatedAt: projects.updatedAt,
    cursorUpdatedAt: sql<string>`to_char(${projects.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  }).from(projects).where(and(...where))
    .orderBy(desc(projects.updatedAt), desc(projects.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => readFields(row, parsed.include_metadata === true)),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ updated_at: last.cursorUpdatedAt, id: last.id })
      : null,
  };
};
