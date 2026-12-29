import { appointmentList } from '@temari/contracts';
import { and, asc, eq, gt, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { activities, calendars, leads, properties } from '../db/schema.ts';
import { encodeCursor, requireCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ starts_at: z.iso.datetime(), id: z.uuid() });

export const appointmentListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = appointmentList.input.parse(input);
  const accountId = ctx.accountId;
  const where: SQL[] = [
    eq(activities.accountId, accountId),
    eq(activities.kind, 'appointment'),
  ];
  if (parsed.from !== undefined) {
    where.push(or(
      isNull(activities.endsAt),
      gt(activities.endsAt, new Date(parsed.from)),
    )!);
  }
  if (parsed.to !== undefined) {
    where.push(lt(activities.startsAt, new Date(parsed.to)));
  }
  if (parsed.status !== undefined) {
    where.push(eq(activities.status, parsed.status));
  }
  if (parsed.lead_id !== undefined) {
    where.push(eq(activities.leadId, parsed.lead_id));
  }
  if (parsed.property_id !== undefined) {
    where.push(eq(activities.propertyId, parsed.property_id));
  }
  if (parsed.calendar !== undefined) {
    where.push(eq(calendars.name, parsed.calendar));
  }
  if (parsed.ref_source !== undefined && parsed.ref_id !== undefined) {
    where.push(eq(activities.refSource, parsed.ref_source));
    where.push(eq(activities.refId, parsed.ref_id));
  }
  if (parsed.cursor !== undefined) {
    const cursor = requireCursor(Cursor, parsed.cursor);
    where.push(sql`(${activities.startsAt}, ${activities.id}) > (
      ${cursor.starts_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx.select({
    id: activities.id,
    leadId: activities.leadId,
    leadName: leads.name,
    propertyId: activities.propertyId,
    propertyName: properties.name,
    status: activities.status,
    outcome: activities.outcome,
    startsAt: activities.startsAt,
    endsAt: activities.endsAt,
    note: activities.note,
    mode: activities.mode,
    meetingUrl: activities.meetingUrl,
    calendarName: calendars.name,
    refSource: activities.refSource,
    refId: activities.refId,
    metadata: activities.metadata,
    createdAt: activities.createdAt,
    updatedAt: activities.updatedAt,
    cursorStartsAt: sql<string>`to_char(${activities.startsAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  }).from(activities)
    .leftJoin(leads, and(
      eq(leads.id, activities.leadId),
      eq(leads.accountId, accountId),
    ))
    .leftJoin(properties, and(
      eq(properties.id, activities.propertyId),
      eq(properties.accountId, accountId),
    ))
    .leftJoin(calendars, and(
      eq(calendars.id, activities.calendarId),
      eq(calendars.accountId, accountId),
    ))
    .where(and(...where))
    .orderBy(asc(activities.startsAt), asc(activities.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      activity_id: row.id,
      lead_id: row.leadId,
      lead_name: row.leadName,
      property_id: row.propertyId,
      property_name: row.propertyName,
      status: row.status,
      outcome: row.outcome,
      starts_at: row.startsAt.toISOString(),
      ends_at: row.endsAt?.toISOString() ?? null,
      note: row.note,
      mode: row.mode,
      meeting_url: row.meetingUrl,
      calendar: row.calendarName,
      ref_source: row.refSource,
      ref_id: row.refId,
      ...(parsed.include_metadata === true ? { metadata: row.metadata } : {}),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ starts_at: last.cursorStartsAt, id: last.id })
      : null,
  };
};
