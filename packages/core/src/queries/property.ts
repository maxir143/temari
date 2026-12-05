import { propertyGet, propertyList } from '@temari/contracts';
import { and, desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { properties } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { loadProperty, propertyFilters } from '../inventory/property.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ updated_at: z.iso.datetime(), id: z.uuid() });

function encodeCursor(value: z.infer<typeof Cursor>): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeCursor(raw: string): z.infer<typeof Cursor> {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (parsed.success) return parsed.data;
  } catch { /* invalid cursor */ }
  throw new CommandError('invalid_input', 'invalid cursor');
}

export const propertyGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertyGet.input.parse(input);
  const found = await loadProperty(tx, ctx.accountId!, parsed.property_id);
  if (!found) throw new CommandError('not_found', 'property_not_found');
  const { row } = found;
  return {
    id: row.id,
    parent_id: row.parentId,
    kind: row.kind,
    subtype: row.subtype,
    name: row.name,
    status: row.status,
    latitude: row.latitude,
    longitude: row.longitude,
    location_labels: row.locationLabels,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    operations: found.operations,
    specs: found.specs,
    external_refs: found.external_refs,
  };
};

export const propertyListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertyList.input.parse(input);
  const where = propertyFilters(ctx.accountId!, parsed);
  if (parsed.cursor) {
    const cursor = decodeCursor(parsed.cursor);
    where.push(sql`(properties.updated_at, properties.id) < (
      ${cursor.updated_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx.select({
    id: properties.id,
    parentId: properties.parentId,
    kind: properties.kind,
    subtype: properties.subtype,
    name: properties.name,
    status: properties.status,
    latitude: properties.latitude,
    longitude: properties.longitude,
    locationLabels: properties.locationLabels,
    createdAt: properties.createdAt,
    updatedAt: properties.updatedAt,
    cursorUpdatedAt: sql<string>`to_char(${properties.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    sources: sql<string[]>`coalesce((
      select array_agg(distinct r.source) from "property_external_refs" r
      where r.account_id = ${ctx.accountId} and r.property_id = "properties"."id"
    ), '{}'::text[])`,
  }).from(properties).where(and(...where))
    .orderBy(desc(properties.updatedAt), desc(properties.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      id: row.id,
      parent_id: row.parentId,
      kind: row.kind,
      subtype: row.subtype,
      name: row.name,
      status: row.status,
      latitude: row.latitude,
      longitude: row.longitude,
      location_labels: row.locationLabels,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
      sources: row.sources,
    })),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ updated_at: last.cursorUpdatedAt, id: last.id })
      : null,
  };
};
