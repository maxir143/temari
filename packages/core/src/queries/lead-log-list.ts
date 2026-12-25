import { leadLogList } from '@temari/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { leadLog, leads, properties } from '../db/schema.ts';
import { publicPlace } from '../assistant/hints.ts';
import { effectivePlaceLateralSql } from '../inventory/property.ts';
import { CommandError } from '../errors.ts';
import type { QueryHandler } from './pipeline.ts';

export const leadLogListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = leadLogList.input.parse(input);
  const [lead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1);
  if (!lead) throw new CommandError('not_found', 'lead not found');

  const filters = [
    eq(leadLog.accountId, ctx.accountId),
    eq(leadLog.leadId, lead.id),
  ];
  if (parsed.category) filters.push(eq(leadLog.category, parsed.category));
  const rows = await tx
    .select({
      id: leadLog.id,
      category: leadLog.category,
      occurredAt: leadLog.occurredAt,
      propertyIds: leadLog.propertyIds,
      summary: leadLog.summary,
      metadata: leadLog.metadata,
    })
    .from(leadLog)
    .where(and(...filters))
    .orderBy(desc(leadLog.occurredAt), desc(leadLog.id))
    .limit(parsed.limit);

  const propertyIds = [...new Set(rows.flatMap((row) => row.propertyIds))];
  const propertyRows = propertyIds.length === 0 ? [] : await tx
    .select({
      id: properties.id,
      name: properties.name,
      active: properties.active,
      neighborhood: sql<string | null>`place.neighborhood`,
      city: sql<string | null>`place.city`,
    })
    .from(properties)
    .leftJoinLateral(sql`${effectivePlaceLateralSql()} as place`, sql`true`)
    .where(and(
      eq(properties.accountId, ctx.accountId),
      inArray(properties.id, propertyIds),
    ));
  const propertyById = new Map(propertyRows.map((property) => [property.id, property]));

  return {
    items: rows.map((row) => ({
      log_id: row.id,
      category: row.category,
      occurred_at: row.occurredAt.toISOString(),
      properties: row.propertyIds.flatMap((propertyId) => {
        const property = propertyById.get(propertyId);
        return property
          ? [{
              property_id: property.id,
              name: property.name,
              place: publicPlace(property.neighborhood, property.city),
              active: property.active,
            }]
          : [];
      }),
      summary: row.summary,
      metadata: row.metadata,
    })),
  };
};
