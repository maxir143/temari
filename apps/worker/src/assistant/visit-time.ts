import { localDay, localInstant, nextDay } from './scheduling.ts';
import type { VisitReading } from './visit-reading.ts';

export type OfferedTime = { starts_at: string };

export type VisitTimeUnclear =
  | 'which_day'
  | 'which_hour'
  | 'which_offer'
  | 'which_time'
  | 'which_timezone';

export type VisitTimeResult =
  | { kind: 'exact'; requested_at: string }
  | {
    kind: 'window';
    from_day: string;
    days: number;
    from_hour?: number;
    until_hour?: number;
  }
  | { kind: 'call' }
  | { kind: 'booked_mention' }
  | { kind: 'open' }
  | { kind: 'unclear'; ask: VisitTimeUnclear }
  | { kind: 'none' };

export type VisitTimeOptions = {
  now: Date;
  timeZone: string;
  offered: readonly OfferedTime[];
};

/** A day further out than this is not a visit time the lead meant. */
const MAX_DAYS_AHEAD = 60;

const WEEKDAY_INDEX: Record<Exclude<VisitReading['weekday'], null>, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

type HourBounds = { from_hour?: number; until_hour?: number };

type DayResult =
  | { kind: 'day'; day: string }
  | { kind: 'range'; from_day: string; days: number }
  | { kind: 'unclear'; ask: 'which_day' };

type HourResult =
  | { kind: 'none' }
  | { kind: 'hour'; hour: number; minute: number };

type HourSpan = { from: number; until: number };

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
}

function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isValidDate(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

function dateString(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function localClock(t: number, timeZone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { hour: get('hour'), minute: get('minute') };
}

function localDateTime(t: number, timeZone: string): string {
  const { hour, minute } = localClock(t, timeZone);
  return `${localDay(t, timeZone)}T${pad2(hour)}:${pad2(minute)}`;
}

/** The written am/pm or day part, then the 1-7 is pm / 8-11 is am default. */
function applyMeridiem(hour: number, reading: VisitReading): number {
  if (reading.meridiem !== 'none') {
    if (hour > 12 || hour === 0) return hour;
    if (reading.meridiem === 'am') return hour === 12 ? 0 : hour;
    return hour === 12 ? 12 : hour + 12;
  }

  if (reading.day_part === 'morning') return hour;
  if (reading.day_part === 'afternoon' || reading.day_part === 'evening') {
    return hour >= 1 && hour <= 11 ? hour + 12 : hour;
  }

  // 1-7 is pm, 8-11 is am, 12 is noon, 13-23 (and 0) as written.
  return hour >= 1 && hour <= 7 ? hour + 12 : hour;
}

/** The clock hour and minute the lead named, after am/pm; null when no hour is named. */
export function namedClock(reading: VisitReading): { hour: number; minute: number } | null {
  const named = resolveHour(reading);
  return named.kind === 'hour' ? { hour: named.hour, minute: named.minute } : null;
}

function resolveHour(reading: VisitReading): HourResult {
  if (reading.hour === null) return { kind: 'none' };
  return {
    kind: 'hour',
    hour: applyMeridiem(reading.hour, reading),
    minute: reading.minute ?? 0,
  };
}

/**
 * End of a written hour range, through the same am/pm rule as its start.
 * Returns null when the two ends contradict each other.
 */
function resolveHourSpan(reading: VisitReading): HourSpan | null {
  if (reading.hour === null || reading.hour_to === null) return null;
  const from = applyMeridiem(reading.hour, reading);
  // A 12 ending a range that starts in the morning is noon, even with a written am.
  const until = from < 12 && reading.hour_to === 12 ? 12 : applyMeridiem(reading.hour_to, reading);
  if (from < until) return { from, until };

  // The start decides the am/pm context of the end: "3 to 8" is 15:00 to 20:00.
  if (from >= 12 && reading.hour_to >= 1 && reading.hour_to <= 11) {
    const shifted = reading.hour_to + 12;
    if (from < shifted) return { from, until: shifted };
  }
  // A written am/pm sitting at the end breaks the range: "11 to 2 de la tarde".
  if (reading.meridiem !== 'none' || reading.day_part !== 'none') {
    const plain = reading.hour >= 1 && reading.hour <= 7 ? reading.hour + 12 : reading.hour;
    if (plain < until) return { from: plain, until };
  }
  return null;
}

function dayPartBounds(dayPart: VisitReading['day_part']): HourBounds {
  switch (dayPart) {
    case 'morning': return { from_hour: 8, until_hour: 12 };
    case 'afternoon': return { from_hour: 12, until_hour: 19 };
    case 'evening': return { from_hour: 18, until_hour: 21 };
    case 'none': return {};
  }
}

/**
 * One function behind every hour bound: the day part intersected with the
 * hour the lead wrote, as a limit or as a range, over one day or over several.
 */
function windowBounds(
  dayPart: HourBounds,
  reading: VisitReading,
  hour: number | null,
  span: HourSpan | null,
  overDays: boolean,
): HourBounds | null {
  let low: number | null = null;
  let high: number | null = null;
  if (span !== null) {
    low = span.from;
    high = span.until;
  } else if (hour !== null && reading.time_is_limit === 'from') {
    low = hour;
  } else if (hour !== null && reading.time_is_limit === 'until') {
    high = hour;
  } else if (hour !== null && overDays) {
    // An exact hour inside a range of days is that hour on each of them;
    // until_hour is exclusive, so H runs from H until H + 1.
    low = hour;
    high = hour + 1;
  }

  let { from_hour: from, until_hour: until } = dayPart;
  if (low !== null) from = from === undefined ? low : Math.max(from, low);
  if (high !== null) until = until === undefined ? high : Math.min(until, high);
  // An empty or inverted half-open range is never a valid bound.
  if (from !== undefined && until !== undefined && from >= until) return null;
  return {
    ...(from === undefined ? {} : { from_hour: from }),
    ...(until === undefined ? {} : { until_hour: until }),
  };
}

function windowResult(from_day: string, days: number, bounds: HourBounds): VisitTimeResult {
  return {
    kind: 'window',
    from_day,
    days,
    ...(bounds.from_hour === undefined ? {} : { from_hour: bounds.from_hour }),
    ...(bounds.until_hour === undefined ? {} : { until_hour: bounds.until_hour }),
  };
}

function unclearDay(): DayResult {
  return { kind: 'unclear', ask: 'which_day' };
}

function isAhead(
  day: string,
  hour: number,
  minute: number,
  nowMs: number,
  timeZone: string,
): boolean {
  return localInstant(`${day}T${pad2(hour)}:${pad2(minute)}`, timeZone).getTime() > nowMs;
}

function notTooFar(day: string, today: string): DayResult {
  if (daysBetween(today, day) > MAX_DAYS_AHEAD) return unclearDay();
  return { kind: 'day', day };
}

/** A resolved day the lead also named a weekday for must fall on that weekday. */
function matchesWeekday(day: string, reading: VisitReading): boolean {
  if (reading.weekday === null) return true;
  return weekdayOf(day) === WEEKDAY_INDEX[reading.weekday];
}

function resolveWeekday(
  reading: VisitReading,
  today: string,
  hour: number | null,
  minute: number,
  nowMs: number,
  timeZone: string,
): DayResult {
  if (reading.weekday === null) return unclearDay();
  const target = WEEKDAY_INDEX[reading.weekday];
  const todayWeekday = weekdayOf(today);
  let delta = (target - todayWeekday + 7) % 7;
  if (delta === 0) {
    if (reading.next_weekday_said) {
      delta = 7;
    } else if (hour !== null && !isAhead(today, hour, minute, nowMs, timeZone)) {
      delta = 7;
    }
  }
  return notTooFar(addDays(today, delta), today);
}

/** The next day on or after `from` with this number, in this month or a later one. */
function resolveDayNumber(dayNumber: number, month: number | null, from: string): DayResult {
  const year = Number(from.slice(0, 4));
  const fromMonth = Number(from.slice(5, 7));

  if (month !== null) {
    if (!isValidDate(year, month, dayNumber)) return unclearDay();
    let candidate = dateString(year, month, dayNumber);
    if (candidate < from) {
      const nextYear = year + 1;
      if (!isValidDate(nextYear, month, dayNumber)) return unclearDay();
      candidate = dateString(nextYear, month, dayNumber);
    }
    return { kind: 'day', day: candidate };
  }

  for (let offset = 0; offset <= 24; offset += 1) {
    const monthIndex = fromMonth - 1 + offset;
    const candidateYear = year + Math.floor(monthIndex / 12);
    const candidateMonth = (monthIndex % 12) + 1;
    if (!isValidDate(candidateYear, candidateMonth, dayNumber)) continue;
    const candidate = dateString(candidateYear, candidateMonth, dayNumber);
    if (candidate >= from) return { kind: 'day', day: candidate };
  }
  return unclearDay();
}

function resolveWeekdayAfterDate(reading: VisitReading, today: string): DayResult {
  if (reading.weekday === null || reading.day_number === null) return unclearDay();
  const base = resolveDayNumber(reading.day_number, reading.month, today);
  if (base.kind !== 'day') return base;
  const target = WEEKDAY_INDEX[reading.weekday];
  let delta = (target - weekdayOf(base.day) + 7) % 7;
  // "The Monday after the 28th" is strictly after that date, never the date itself.
  if (delta === 0) delta = 7;
  return notTooFar(addDays(base.day, delta), today);
}

function applyDayLimit(result: DayResult, reading: VisitReading, today: string): DayResult {
  if (result.kind !== 'day' || reading.day_limit === 'exact') return result;
  const fromDay = reading.day_limit === 'from' ? result.day : addDays(result.day, 1);
  if (daysBetween(today, fromDay) > MAX_DAYS_AHEAD) return unclearDay();
  return { kind: 'range', from_day: fromDay, days: 7 };
}

/** Only the end's month written: the start is in that month when its number is not higher than the end's, else in the month before. */
function startBeforeEnd(reading: VisitReading, end: string): DayResult {
  const monthTo = reading.month_to!;
  const endMonth = Number(end.slice(5, 7));
  const startMonth = reading.day_number! <= reading.day_number_to!
    ? monthTo
    : monthTo === 1 ? 12 : monthTo - 1;
  const year = Number(end.slice(0, 4)) - (startMonth > endMonth ? 1 : 0);
  if (!isValidDate(year, startMonth, reading.day_number!)) return unclearDay();
  return { kind: 'day', day: dateString(year, startMonth, reading.day_number!) };
}

function resolveDate(reading: VisitReading, today: string): DayResult {
  if (reading.day_number === null) return unclearDay();
  let start: DayResult;
  let end: DayResult | null = null;
  if (reading.day_number_to !== null && reading.month === null && reading.month_to !== null) {
    end = resolveDayNumber(reading.day_number_to, reading.month_to, today);
    start = end.kind === 'day' ? startBeforeEnd(reading, end.day) : end;
  } else {
    start = resolveDayNumber(reading.day_number, reading.month, today);
  }
  if (start.kind !== 'day') return start;
  if (!matchesWeekday(start.day, reading)) return unclearDay();
  if (reading.day_number_to === null) return notTooFar(start.day, today);

  if (end === null) {
    end = resolveDayNumber(reading.day_number_to, reading.month_to, start.day);
  }
  if (end.kind !== 'day') return end;
  // A range whose only written month already started counts from today.
  const from = start.day < today && end.day >= today ? today : start.day;
  const days = daysBetween(from, end.day) + 1;
  if (days < 1 || daysBetween(today, from) > MAX_DAYS_AHEAD) return unclearDay();
  return { kind: 'range', from_day: from, days };
}

function resolveThisWeek(today: string): DayResult {
  const weekday = weekdayOf(today);
  const days = weekday === 0 ? 1 : 8 - weekday;
  return { kind: 'range', from_day: today, days };
}

/** The Monday strictly after today. */
function nextMonday(today: string): string {
  const weekday = weekdayOf(today);
  let delta = (1 - weekday + 7) % 7;
  if (delta === 0) delta = 7;
  return addDays(today, delta);
}

function resolveNextWeek(today: string): DayResult {
  return { kind: 'range', from_day: nextMonday(today), days: 7 };
}

function resolveWeekend(today: string): DayResult {
  const weekday = weekdayOf(today);
  if (weekday === 0) return { kind: 'range', from_day: today, days: 1 };
  if (weekday === 6) return { kind: 'range', from_day: today, days: 2 };
  return { kind: 'range', from_day: addDays(today, 6 - weekday), days: 2 };
}

/** "Next week" and "the weekend" said together: the weekend of the week that starts next Monday. */
function resolveNextWeekWeekend(today: string): DayResult {
  return { kind: 'range', from_day: addDays(nextMonday(today), 5), days: 2 };
}

/** Said on a weekend, "next weekend" is the one in next week; said on a weekday, it is the coming one. */
function resolveNextWeekend(today: string): DayResult {
  const weekday = weekdayOf(today);
  if (weekday === 0 || weekday === 6) {
    return { kind: 'range', from_day: addDays(nextMonday(today), 5), days: 2 };
  }
  return resolveWeekend(today);
}

/** Said Monday to Thursday, "entre semana" is today through Friday; otherwise next Monday through Friday. */
function resolveWeekdays(today: string): DayResult {
  const weekday = weekdayOf(today);
  if (weekday >= 1 && weekday <= 4) return { kind: 'range', from_day: today, days: 6 - weekday };
  return { kind: 'range', from_day: nextMonday(today), days: 5 };
}

function resolveStatedDay(
  reading: VisitReading,
  today: string,
  hour: number | null,
  minute: number,
  nowMs: number,
  timeZone: string,
): DayResult | null {
  // A named weekday always names one day, even when the reader called the wish a weekend or weekdays.
  const groupKind = reading.day_kind === 'weekend'
    || reading.day_kind === 'next_weekend'
    || reading.day_kind === 'next_week_weekend'
    || reading.day_kind === 'weekdays';
  const dayKind = groupKind && reading.weekday !== null ? 'weekday' : reading.day_kind;

  // Weekday + after date names the first such weekday strictly after that date;
  // the date is only the starting point, so the weekday/date mismatch check does not apply.
  if (
    reading.day_limit === 'after'
    && reading.weekday !== null
    && reading.day_number !== null
    && (dayKind === 'weekday' || dayKind === 'date' || dayKind === 'none')
  ) {
    return resolveWeekdayAfterDate(reading, today);
  }

  let result: DayResult | null;
  switch (dayKind) {
    case 'none':
      return null;
    case 'today':
    case 'tomorrow':
    case 'day_after_tomorrow': {
      const day = dayKind === 'today'
        ? today
        : dayKind === 'tomorrow'
          ? nextDay(today)
          : nextDay(nextDay(today));
      result = matchesWeekday(day, reading) ? notTooFar(day, today) : unclearDay();
      break;
    }
    case 'weekday': {
      if (reading.weekday === null) {
        result = unclearDay();
        break;
      }
      if (reading.day_number !== null) {
        // The number is the precise one inside the named weekday: "friday the 25th".
        const byNumber = resolveDayNumber(reading.day_number, reading.month, today);
        if (byNumber.kind !== 'day') return byNumber;
        if (weekdayOf(byNumber.day) !== WEEKDAY_INDEX[reading.weekday]) {
          result = unclearDay();
          break;
        }
        result = notTooFar(byNumber.day, today);
        break;
      }
      result = resolveWeekday(reading, today, hour, minute, nowMs, timeZone);
      break;
    }
    case 'date':
      result = resolveDate(reading, today);
      break;
    case 'this_week':
      result = resolveThisWeek(today);
      break;
    case 'next_week':
      result = resolveNextWeek(today);
      break;
    case 'weekend':
      result = resolveWeekend(today);
      break;
    case 'next_weekend':
      result = resolveNextWeekend(today);
      break;
    case 'next_week_weekend':
      result = resolveNextWeekWeekend(today);
      break;
    case 'weekdays':
      result = resolveWeekdays(today);
      break;
  }
  return applyDayLimit(result, reading, today);
}

/** The one day the offered times share; nothing else may stand in for a missing day. */
function sharedOfferDay(offered: readonly OfferedTime[], timeZone: string): DayResult | null {
  const days = new Set<string>();
  for (const offer of offered) {
    const ms = Date.parse(offer.starts_at);
    if (!Number.isFinite(ms)) continue;
    days.add(localDay(ms, timeZone));
    if (days.size > 1) return null;
  }
  const [only] = [...days];
  return only === undefined ? null : { kind: 'day', day: only };
}

function exactFromOffer(ms: number, nowMs: number, timeZone: string): VisitTimeResult {
  if (ms <= nowMs) return { kind: 'unclear', ask: 'which_day' };
  return { kind: 'exact', requested_at: localDateTime(ms, timeZone) };
}

/** The offers the lead's hour and day fit; a null hour or day fits every offer on that count. */
function fittingOffers(
  offers: readonly number[],
  hour: number | null,
  dayResult: Extract<DayResult, { kind: 'day' | 'range' }> | null,
  timeZone: string,
): number[] {
  return offers.filter((ms) => {
    if (hour !== null && localClock(ms, timeZone).hour !== hour) return false;
    if (dayResult === null) return true;
    const day = localDay(ms, timeZone);
    if (dayResult.kind === 'day') return day === dayResult.day;
    const offset = daysBetween(dayResult.from_day, day);
    return offset >= 0 && offset < dayResult.days;
  });
}

function resolveAccept(
  reading: VisitReading,
  options: VisitTimeOptions,
): VisitTimeResult | null {
  const { now, timeZone, offered } = options;
  const nowMs = now.getTime();
  const offers = offered
    .map((offer) => Date.parse(offer.starts_at))
    .filter((ms) => Number.isFinite(ms));
  // With no offers the lead's own day and hour follow the normal rules; a bare yes becomes open.
  if (offers.length === 0) return null;
  // More than one possible time named: nothing is certain enough to book.
  if (reading.several_times) return { kind: 'unclear', ask: 'which_time' };
  // A position past the offered list is never another offer, even when its day or hour matches one.
  if (reading.offer_index !== null && reading.offer_index > offers.length) {
    return { kind: 'unclear', ask: 'which_offer' };
  }

  const hourResult = resolveHour(reading);
  const hour = hourResult.kind === 'hour' ? hourResult.hour : null;
  const minute = hourResult.kind === 'hour' ? hourResult.minute : 0;

  const pointed = reading.offer_index !== null
    && reading.offer_index >= 1
    && reading.offer_index <= offers.length
    ? offers[reading.offer_index - 1]!
    : null;

  // An hour the lead wrote beats the pointed offer when that offer starts at another hour.
  if (pointed !== null && (hour === null || localClock(pointed, timeZone).hour === hour)) {
    return exactFromOffer(pointed, nowMs, timeZone);
  }
  // Only a missing index may fall back to the single offer; an index outside the list is unclear.
  if (reading.offer_index === null && offers.length === 1) {
    return exactFromOffer(offers[0]!, nowMs, timeZone);
  }

  const today = localDay(nowMs, timeZone);
  const dayResult = resolveStatedDay(reading, today, hour, minute, nowMs, timeZone);
  if (dayResult !== null && dayResult.kind === 'unclear') {
    return { kind: 'unclear', ask: 'which_day' };
  }

  const filtered = fittingOffers(offers, hour, dayResult, timeZone);

  if ((hour !== null || dayResult !== null) && filtered.length === 1) {
    return exactFromOffer(filtered[0]!, nowMs, timeZone);
  }
  return { kind: 'unclear', ask: 'which_offer' };
}

/**
 * A decision picked one offer, but the lead's own hour or day fits more than one offered time:
 * the pick is not certain enough to book. Pure; false without an index-free hour or day.
 */
export function chosenOfferIsAmbiguous(reading: VisitReading, options: VisitTimeOptions): boolean {
  const { now, timeZone, offered } = options;
  if (reading.offer_index !== null) return false;
  const nowMs = now.getTime();
  const offers = offered
    .map((offer) => Date.parse(offer.starts_at))
    .filter((ms) => Number.isFinite(ms));
  const hourResult = resolveHour(reading);
  const hour = hourResult.kind === 'hour' ? hourResult.hour : null;
  const minute = hourResult.kind === 'hour' ? hourResult.minute : 0;
  const dayResult = resolveStatedDay(reading, localDay(nowMs, timeZone), hour, minute, nowMs, timeZone);
  if (dayResult?.kind === 'unclear') return false;
  if (hour === null && dayResult === null) return false;
  return fittingOffers(offers, hour, dayResult, timeZone).length > 1;
}

/**
 * Hour bounds of an hour the lead wrote with no day, so an ask offers inside them.
 * Null when the reading names a day, several times or no hour, or the bounds are empty.
 */
export function hourBoundsWithoutDay(reading: VisitReading): HourBounds | null {
  if (reading.day_kind !== 'none' || reading.several_times) return null;
  const hour = resolveHour(reading);
  if (hour.kind !== 'hour') return null;
  const hasSpan = reading.hour_to !== null;
  const span = hasSpan ? resolveHourSpan(reading) : null;
  if (hasSpan && span === null) return null;
  return windowBounds(dayPartBounds(reading.day_part), reading, hour.hour, span, true);
}

/**
 * Business rules for a visit reading, in the account timezone. No model, no DB.
 * 'exact' is what code books, so it is returned only when one single visit
 * time is certain: every doubt becomes a window or one question.
 */
export function resolveVisitTime(
  reading: VisitReading,
  options: VisitTimeOptions,
): VisitTimeResult {
  const { now, timeZone, offered } = options;

  // A phone call is never booked by code; an online meeting resolves its time like a visit.
  if (reading.mode === 'call') return { kind: 'call' };
  // The lead reports a visit already agreed, without asking for a new time.
  if (reading.intent === 'mentions_booked') return { kind: 'booked_mention' };
  if (
    reading.intent === 'none'
    || reading.intent === 'declines_offer'
    || reading.intent === 'cancel_visit'
  ) {
    return { kind: 'none' };
  }
  // An hour named for another city or zone cannot be read in the account timezone.
  if (reading.other_timezone && reading.hour !== null) {
    return { kind: 'unclear', ask: 'which_timezone' };
  }

  if (reading.intent === 'accepts_offer') {
    const accepted = resolveAccept(reading, options);
    if (accepted !== null) return accepted;
  }

  const nowMs = now.getTime();
  const today = localDay(nowMs, timeZone);
  const hourResult = resolveHour(reading);
  const hour = hourResult.kind === 'hour' ? hourResult.hour : null;
  const minute = hourResult.kind === 'hour' ? hourResult.minute : 0;
  const hasSpan = reading.hour !== null && reading.hour_to !== null;
  const span = hasSpan ? resolveHourSpan(reading) : null;
  if (hasSpan && span === null) return { kind: 'unclear', ask: 'which_hour' };

  let dayResult = resolveStatedDay(reading, today, hour, minute, nowMs, timeZone);
  if (dayResult === null && hour !== null) {
    const shared = sharedOfferDay(offered, timeZone);
    dayResult = shared === null ? null : applyDayLimit(shared, reading, today);
  }
  if (dayResult !== null && dayResult.kind === 'unclear') {
    return { kind: 'unclear', ask: reading.several_times ? 'which_time' : 'which_day' };
  }

  const dayPart = dayPartBounds(reading.day_part);

  // More than one possible time: code offers inside them and books none of them.
  if (reading.several_times) {
    if (dayResult === null) return { kind: 'unclear', ask: 'which_time' };
    return dayResult.kind === 'day'
      ? windowResult(dayResult.day, 1, dayPart)
      : windowResult(dayResult.from_day, dayResult.days, dayPart);
  }

  if (dayResult === null) {
    // An hour with no day of its own is a day we cannot know.
    return hour === null ? { kind: 'open' } : { kind: 'unclear', ask: 'which_day' };
  }

  if (dayResult.kind === 'range') {
    const bounds = windowBounds(dayPart, reading, hour, span, true);
    if (bounds === null) return { kind: 'unclear', ask: 'which_hour' };
    return windowResult(dayResult.from_day, dayResult.days, bounds);
  }

  if (hour === null) return windowResult(dayResult.day, 1, dayPart);

  if (span !== null || reading.time_is_limit === 'from' || reading.time_is_limit === 'until') {
    const bounds = windowBounds(dayPart, reading, hour, span, false);
    if (bounds === null) return { kind: 'unclear', ask: 'which_hour' };
    return windowResult(dayResult.day, 1, bounds);
  }

  const requested = `${dayResult.day}T${pad2(hour)}:${pad2(minute)}`;
  if (localInstant(requested, timeZone).getTime() <= nowMs) {
    return { kind: 'unclear', ask: 'which_day' };
  }
  return { kind: 'exact', requested_at: requested };
}
