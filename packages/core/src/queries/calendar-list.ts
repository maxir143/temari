import { calendarList } from '@temari/contracts';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { agentAvailability, calendars } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const calendarListHandler: QueryHandler = async (tx, input, ctx) => {
  calendarList.input.parse(input);

  const rows = await tx
    .select({
      id: calendars.id,
      name: calendars.name,
      timezone: calendars.timezone,
      visitCapacity: calendars.visitCapacity,
    })
    .from(calendars)
    .where(eq(calendars.accountId, ctx.accountId))
    .orderBy(asc(calendars.name));
  const windows = await tx
    .select({
      calendarId: agentAvailability.calendarId,
      weekday: agentAvailability.weekday,
      start: agentAvailability.startMinute,
      end: agentAvailability.endMinute,
    })
    .from(agentAvailability)
    .where(and(
      eq(agentAvailability.accountId, ctx.accountId),
      isNotNull(agentAvailability.calendarId),
    ))
    .orderBy(
      asc(agentAvailability.weekday),
      asc(agentAvailability.startMinute),
      asc(agentAvailability.id),
    );

  return {
    items: rows.map((row) => ({
      name: row.name,
      timezone: row.timezone,
      visit_capacity: row.visitCapacity,
      slots: windows
        .filter((window) => window.calendarId === row.id)
        .map((window) => ({ weekday: window.weekday, start: window.start, end: window.end })),
    })),
  };
};
