import { propertyGet, propertyList } from '@temari/contracts';
import { and, desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { properties } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { loadProperty, propertyFilters } from '../inventory/property.ts';
import { encodeCursor, requireCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ updated_at: z.iso.datetime(), id: z.uuid() });

export const propertyGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertyGet.input.parse(input);
  const found = await loadProperty(tx, ctx.accountId!, parsed.property_id);
  if (!found) throw new CommandError('not_found', 'property_not_found');
  const { row } = found;
  return {
    id: row.id,
    parent_id: row.parentId,
    project_id: row.projectId,
    kind: row.kind,
    use: row.use,
    subtype: row.subtype,
    name: row.name,
    description: row.description,
    status: row.status,
    location: {
      latitude: found.location.latitude,
      longitude: found.location.longitude,
      precision: found.location.precision,
      address_public: found.location.address_public,
      address_private: found.location.address_private,
      reveal_private_address: found.location.reveal_private_address,
    },
    location_inherited: found.location.inherited,
    placement: {
      floor: row.floor,
      tower: row.tower,
    },
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    delivery: found.delivery.stage === null ? null : {
      stage: found.delivery.stage,
      date: found.delivery.date,
      date_precision: found.delivery.date_precision,
      finish: found.delivery.finish,
      inherited: found.delivery.inherited,
    },
    financials: { operations: found.operations },
    specs: found.specs,
    external_refs: found.external_refs,
  };
};

export const propertyListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertyList.input.parse(input);
  const where = propertyFilters(ctx.accountId!, parsed);
  if (parsed.cursor) {
    const cursor = requireCursor(Cursor, parsed.cursor);
    where.push(sql`(properties.updated_at, properties.id) < (
      ${cursor.updated_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx.select({
    id: properties.id,
    parentId: properties.parentId,
    projectId: properties.projectId,
    kind: properties.kind,
    use: properties.use,
    subtype: properties.subtype,
    name: properties.name,
    description: properties.description,
    status: properties.status,
    latitude: properties.latitude,
    longitude: properties.longitude,
    locationPrecision: properties.locationPrecision,
    addressPublic: properties.addressPublic,
    addressPrivate: properties.addressPrivate,
    revealPrivateAddress: properties.revealPrivateAddress,
    floor: properties.floor,
    tower: properties.tower,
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
      project_id: row.projectId,
      kind: row.kind,
      use: row.use,
      subtype: row.subtype,
      name: row.name,
      description: row.description,
      status: row.status,
      location: {
        latitude: row.latitude,
        longitude: row.longitude,
        precision: row.locationPrecision,
        address_public: row.addressPublic,
        address_private: row.addressPrivate,
        reveal_private_address: row.revealPrivateAddress,
      },
      placement: {
        floor: row.floor,
        tower: row.tower,
      },
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
      sources: row.sources,
    })),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ updated_at: last.cursorUpdatedAt, id: last.id })
      : null,
  };
};
