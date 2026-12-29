import { zoneList } from '@temari/contracts';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { foldSql } from '../db/fold.ts';
import { zones } from '../db/schema.ts';
import {
  activePlacesCteSql, executedRows, PLACE_KEYS,
} from '../inventory/places.ts';
import { encodeCursor, requireCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ name: z.string(), id: z.uuid() });

export const zoneListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = zoneList.input.parse(input);
  const where: SQL[] = [eq(zones.accountId, ctx.accountId)];
  if (parsed.cursor) {
    const cursor = requireCursor(Cursor, parsed.cursor);
    where.push(sql`(zones.name, zones.id) > (${cursor.name}, ${cursor.id}::uuid)`);
  }

  const rows = await tx.select({
    id: zones.id,
    name: zones.name,
    aliases: zones.aliases,
    members: zones.members,
    refSource: zones.refSource,
    refId: zones.refId,
    metadata: zones.metadata,
    createdAt: zones.createdAt,
    updatedAt: zones.updatedAt,
  }).from(zones).where(and(...where))
    .orderBy(asc(zones.name), asc(zones.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const counts = new Map<string, number>();
  if (page.length > 0) {
    const ids = JSON.stringify(page.map((row) => row.id));
    const memberMatch = sql.join(PLACE_KEYS.map((key) => sql`(
      not jsonb_exists(zone_member.member, ${key})
      or active_place.${sql.identifier(`${key}_fold`)}
        = ${foldSql(sql`zone_member.member ->> ${key}`)}
    )`), sql` and `);
    const result = await tx.execute(sql`
      with ${activePlacesCteSql(ctx.accountId, ctx.inventoryScope)}
      select
        zones.id,
        coalesce((
          select sum(active_place.active_properties)::int
          from active_places active_place
          where exists (
            select 1
            from jsonb_array_elements(zones.members) as zone_member(member)
            where ${memberMatch}
          )
        ), 0)::int as active_properties
      from zones
      where zones.account_id = ${ctx.accountId}
        and zones.id in (
          select (jsonb_array_elements_text(${ids}::jsonb))::uuid
        )
    `);
    for (const row of executedRows<{ id: string; active_properties: number | string }>(result)) {
      counts.set(row.id, Number(row.active_properties));
    }
  }

  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      id: row.id,
      name: row.name,
      aliases: row.aliases,
      members: row.members,
      ref_source: row.refSource,
      ref_id: row.refId,
      ...(parsed.include_metadata === true ? { metadata: row.metadata } : {}),
      active_properties: counts.get(row.id) ?? 0,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ name: last.name, id: last.id })
      : null,
  };
};
