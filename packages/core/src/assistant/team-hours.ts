import { and, eq } from 'drizzle-orm';
import { inCalendar, loadLeadCalendar } from '../calendar.ts';
import type { Db } from '../db/client.ts';
import { agentAvailability } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { addDay, wallInstant } from './next-sendable.ts';
import { localDate, localTime } from './slots.ts';

/**
 * When the lead's calendar weekly hours next open after `now`, in the calendar's timezone.
 * Null when the calendar has no hours or is open now. Busy visits do not count.
 */
export async function nextTeamOpenAt(
  db: Db,
  accountId: string,
  leadId: string,
  now: Date,
): Promise<{ startsAt: Date; timezone: string } | null> {
  const calendar = await loadLeadCalendar(db, accountId, leadId);
  const windows = await withAccount(db, accountId, (tx) => tx
    .select({
      weekday: agentAvailability.weekday,
      startMinute: agentAvailability.startMinute,
      endMinute: agentAvailability.endMinute,
    })
    .from(agentAvailability)
    .where(and(
      eq(agentAvailability.accountId, accountId),
      inCalendar(agentAvailability.calendarId, calendar.id),
    )));
  if (windows.length === 0) return null;

  const timezone = calendar.timezone;
  const today = localTime(now, timezone);
  if (windows.some((w) => w.weekday === today.weekday
    && w.startMinute <= today.minute && today.minute < w.endMinute)) return null;

  let day = localDate(now, timezone);
  for (let offset = 0; offset <= 7; offset++) {
    const weekday = (today.weekday + offset) % 7;
    const starts = windows
      .filter((w) => w.weekday === weekday)
      .map((w) => w.startMinute)
      .sort((a, b) => a - b);
    for (const start of starts) {
      const startsAt = wallInstant(day, start, timezone);
      if (startsAt.getTime() > now.getTime()) return { startsAt, timezone };
    }
    day = addDay(day);
  }
  return null;
}
