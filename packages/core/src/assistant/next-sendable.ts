import { QUIET_HOURS } from '@temari/contracts';
import { localDate, localTime, type CalendarDate } from './slots.ts';

function minuteOf(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return hours! * 60 + minutes!;
}

const START = minuteOf(QUIET_HOURS.start);
const END = minuteOf(QUIET_HOURS.end);

function dateKey(date: CalendarDate): number {
  return Date.UTC(date.year, date.month - 1, date.day);
}

function addDay(date: CalendarDate): CalendarDate {
  const next = new Date(dateKey(date) + 86_400_000);
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  };
}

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

/** Local wall-clock minute on a calendar date, resolved through the same Intl offsets. */
function wallInstant(date: CalendarDate, minute: number, timeZone: string): Date {
  const wallUtc = dateKey(date) + minute * 60_000;
  let guess = wallUtc;
  for (let attempt = 0; attempt < 3; attempt++) {
    const next = wallUtc - offsetMsAt(guess, timeZone);
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/** The instant itself inside local [09:00, 21:00); otherwise the next local 09:00. */
export function nextSendableAt(instant: Date, timeZone: string): Date {
  const { minute } = localTime(instant, timeZone);
  if (minute >= END && minute < START) return instant;
  const date = localDate(instant, timeZone);
  return wallInstant(minute >= START ? addDay(date) : date, END, timeZone);
}
