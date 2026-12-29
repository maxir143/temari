import { z } from 'zod';
import { and, eq, gt, isNull, lt, ne, or } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { inCalendar } from '../calendar.ts';
import { accounts, activities, agentAvailability, calendars } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Shared with appointment.book: weekday and minute are evaluated in the slot's timezone. */
export function localTime(instant: Date, timeZone: string): { weekday: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return {
    weekday: WEEKDAYS.indexOf(part('weekday')),
    minute: Number(part('hour')) * 60 + Number(part('minute'))
      + Number(part('second')) / 60 + Number(part('fractionalSecond')) / 60_000,
  };
}

export type CalendarDate = { year: number; month: number; day: number };

export function localDate(instant: Date, timeZone: string): CalendarDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return {
    year: Number(part('year')),
    month: Number(part('month')),
    day: Number(part('day')),
  };
}

function dateKey(date: CalendarDate): number {
  return Date.UTC(date.year, date.month - 1, date.day);
}

function addDays(date: CalendarDate, days: number): CalendarDate {
  const next = new Date(dateKey(date) + days * 86_400_000);
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  };
}

/** The offset in force at an instant, derived from the same Intl data as localTime. */
function offsetMsAt(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(utcMs));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  const asUtc = Date.UTC(
    Number(part('year')),
    Number(part('month')) - 1,
    Number(part('day')),
    Number(part('hour')),
    Number(part('minute')),
    Number(part('second')),
  );
  return asUtc - utcMs;
}

/** Resolve a wall-clock minute to an instant; null when that local time does not exist. */
function zonedInstant(date: CalendarDate, minute: number, timeZone: string): Date | null {
  // An end at 1440 is the next local midnight, not an invalid minute.
  const dayOffset = Math.floor(minute / 1440);
  const wallMinute = minute % 1440;
  const wallUtc = dateKey(date) + dayOffset * 86_400_000 + wallMinute * 60_000;
  let guess = wallUtc;
  for (let attempt = 0; attempt < 3; attempt++) {
    const next = wallUtc - offsetMsAt(guess, timeZone);
    if (next === guess) break;
    guess = next;
  }
  const candidate = new Date(guess);
  const local = localTime(candidate, timeZone);
  const calendar = localDate(candidate, timeZone);
  const expected = dateKey(date) + dayOffset * 86_400_000;
  if (dateKey(calendar) !== expected || local.minute !== wallMinute) return null;
  return candidate;
}

const slotSearch = z.object({
  from: z.date(),
  days: z.number().int().min(1).max(14).default(7),
  /** Exclusive window end; overrides `days`. A caller that names a local day passes
   * the next local midnight, because a DST day is 23 or 25 hours long. */
  until: z.date().optional(),
  durationMinutes: z.number().int().min(15).max(240).default(60),
  limit: z.number().int().min(1).max(500).default(10),
  /** Ignore one appointment when counting overlapping places (a visit being moved). */
  excludeActivityId: z.uuid().optional(),
  /** Named calendar to search; null is the account default calendar. */
  calendarId: z.uuid().nullable().default(null),
});

export type OpenSlot = { startsAt: Date; endsAt: Date };

/**
 * Read upcoming bookable windows inside the account's availability, on the
 * duration grid from each slot start. DST gaps are skipped; a booking on an
 * ambiguous wall-clock minute blocks its other occurrence too when the two
 * instants overlap.
 */
export async function findOpenSlots(
  db: Db,
  accountId: string,
  input: z.input<typeof slotSearch>,
): Promise<OpenSlot[]> {
  const parsed = slotSearch.parse(input);
  return withAccount(db, accountId, async (tx) => {
    const availability = await tx
      .select()
      .from(agentAvailability)
      .where(and(
        eq(agentAvailability.accountId, accountId),
        inCalendar(agentAvailability.calendarId, parsed.calendarId),
      ));
    if (availability.length === 0) return [];

    const [account] = await tx
      .select({ visitCapacity: accounts.visitCapacity })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (!account) return [];
    let visitCapacity = account.visitCapacity;
    if (parsed.calendarId !== null) {
      const [named] = await tx
        .select({ visitCapacity: calendars.visitCapacity })
        .from(calendars)
        .where(and(eq(calendars.accountId, accountId), eq(calendars.id, parsed.calendarId)))
        .limit(1);
      if (!named) return [];
      visitCapacity = named.visitCapacity;
    }

    const fromMs = parsed.from.getTime();
    const windowEndMs = parsed.until?.getTime() ?? fromMs + parsed.days * 86_400_000;
    const nowMs = Date.now();
    const appointments = await tx
      .select({ startsAt: activities.startsAt, endsAt: activities.endsAt })
      .from(activities)
      .where(and(
        eq(activities.accountId, accountId),
        inCalendar(activities.calendarId, parsed.calendarId),
        eq(activities.kind, 'appointment'),
        eq(activities.status, 'scheduled'),
        lt(activities.startsAt, new Date(windowEndMs + parsed.durationMinutes * 60_000)),
        or(isNull(activities.endsAt), gt(activities.endsAt, parsed.from)),
        ...(parsed.excludeActivityId === undefined
          ? []
          : [ne(activities.id, parsed.excludeActivityId)]),
      ));

    const open: OpenSlot[] = [];
    for (const availabilityRow of availability) {
      let calendar = localDate(parsed.from, availabilityRow.timezone);
      const last = localDate(new Date(windowEndMs - 1), availabilityRow.timezone);
      while (dateKey(calendar) <= dateKey(last)) {
        const weekday = new Date(dateKey(calendar)).getUTCDay();
        if (weekday === availabilityRow.weekday) {
          for (
            let minute = availabilityRow.startMinute;
            minute + parsed.durationMinutes <= availabilityRow.endMinute;
            minute += parsed.durationMinutes
          ) {
            const startsAt = zonedInstant(calendar, minute, availabilityRow.timezone);
            const endsAt = zonedInstant(
              calendar, minute + parsed.durationMinutes, availabilityRow.timezone,
            );
            if (!startsAt || !endsAt) continue;
            const startMs = startsAt.getTime();
            const endMs = endsAt.getTime();
            if (startMs < fromMs || startMs < nowMs || startMs >= windowEndMs) continue;

            const wallEnd = minute + parsed.durationMinutes;
            const startLocal = localTime(startsAt, availabilityRow.timezone);
            const endLocal = localTime(endsAt, availabilityRow.timezone);
            if (startLocal.weekday !== weekday || startLocal.minute !== minute) continue;
            if (endLocal.weekday !== (wallEnd === 1440 ? (weekday + 1) % 7 : weekday)) continue;
            if (endLocal.minute !== wallEnd % 1440) continue;

            const overlapping = appointments.filter((appointment) =>
              appointment.startsAt.getTime() < endMs
              && (appointment.endsAt === null || appointment.endsAt.getTime() > startMs)).length;
            if (overlapping < visitCapacity) open.push({ startsAt, endsAt });
          }
        }
        calendar = addDays(calendar, 1);
      }
    }

    return open
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()
        || a.endsAt.getTime() - b.endsAt.getTime())
      .slice(0, parsed.limit);
  });
}
