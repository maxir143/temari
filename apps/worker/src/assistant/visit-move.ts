import { localDay, localInstant } from './scheduling.ts';
import type { VisitReading } from './visit-reading.ts';
import { resolveVisitTime, type VisitTimeResult, type VisitTimeUnclear } from './visit-time.ts';

export type VisitMoveHome = { id: string; anchored: boolean };

export type VisitMove =
  | { move: 'book'; requested_at: string; property_id?: string; mode?: 'online' }
  | {
    move: 'offer';
    day?: string;
    days?: number;
    from_hour?: number;
    until_hour?: number;
  }
  | { move: 'ask'; ask: VisitTimeUnclear };

export type ReplyOffers = {
  slots?: Array<{ starts_at?: string; label?: string }>;
  ranges?: Array<{ label?: string; day?: string }>;
};

/**
 * The next visit move code makes from the reading and its resolution. A call,
 * a booked mention, a change or cancel, an exact time with no known home, and
 * everything else without a move stays with today's free agent reply.
 */
export function nextVisitMove({
  reading,
  resolved,
  home,
}: {
  reading: VisitReading;
  resolved: VisitTimeResult;
  home: VisitMoveHome | null;
}): VisitMove | null {
  if (reading.intent === 'change_visit' || reading.intent === 'cancel_visit') return null;
  switch (resolved.kind) {
    case 'exact':
      // An online meeting needs no home; a visit needs one the chat names.
      if (home === null && reading.mode !== 'online') return null;
      return {
        move: 'book',
        requested_at: resolved.requested_at,
        ...(home === null || home.anchored ? {} : { property_id: home.id }),
        ...(reading.mode === 'online' ? { mode: 'online' as const } : {}),
      };
    case 'window':
      return {
        move: 'offer',
        day: resolved.from_day,
        days: Math.min(resolved.days, 14),
        ...(resolved.from_hour === undefined ? {} : { from_hour: resolved.from_hour }),
        ...(resolved.until_hour === undefined ? {} : { until_hour: resolved.until_hour }),
      };
    case 'open':
      return reading.intent === 'wants_visit' || reading.intent === 'asks_times'
        ? { move: 'offer' }
        : null;
    case 'unclear':
      // A time from another zone goes to the free agent, which books the converted hour.
      return resolved.ask === 'which_timezone' ? null : { move: 'ask', ask: resolved.ask };
    case 'call':
    case 'booked_mention':
    case 'none':
      return null;
  }
}

/**
 * The local day an unclear hour question can search in, when the reading or the
 * offered times name one; undefined means the caller uses the default window.
 */
export function knownDayOf({
  reading,
  offered,
  now,
  timeZone,
}: {
  reading: VisitReading;
  offered: readonly { starts_at: string }[];
  now: Date;
  timeZone: string;
}): string | undefined {
  const dayReading: VisitReading = {
    ...reading,
    intent: 'wants_visit',
    hour: null,
    hour_to: null,
    minute: null,
    meridiem: 'none',
    day_part: 'none',
    time_is_limit: 'exact',
    several_times: false,
    offer_index: null,
  };
  const resolved = resolveVisitTime(dayReading, { now, timeZone, offered });
  if (resolved.kind === 'window') return resolved.from_day;
  if (resolved.kind === 'exact') return resolved.requested_at.slice(0, 10);
  // An hour may name a day only through the shared day of the offered times.
  const offeredDays = new Set<string>();
  for (const offer of offered) {
    const ms = Date.parse(offer.starts_at);
    if (Number.isFinite(ms)) offeredDays.add(localDay(ms, timeZone));
  }
  const [only] = [...offeredDays];
  return offeredDays.size === 1 ? only : undefined;
}

/**
 * The future local day of the newest outbound offer: the one day its valid
 * times share. Older offers are never read, so a later chat can reuse the day.
 */
export function lastOfferedDay({
  messages,
  now,
  timeZone,
}: {
  messages: readonly { direction: string; meta: { offered_times?: readonly string[] } }[];
  now: Date;
  timeZone: string;
}): string | undefined {
  for (const message of [...messages].reverse()) {
    if (message.direction !== 'outbound') continue;
    const days = new Set<string>();
    for (const starts_at of message.meta.offered_times ?? []) {
      const ms = Date.parse(starts_at);
      if (Number.isFinite(ms)) days.add(localDay(ms, timeZone));
    }
    if (days.size === 0) continue;
    const [day] = [...days];
    return days.size === 1 && day! > localDay(now.getTime(), timeZone) ? day : undefined;
  }
  return undefined;
}

function localHourOf(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  return Number(parts.find((part) => part.type === 'hour')?.value);
}

type HourCandidates = Set<number>;

function addRawCandidates(
  set: HourCandidates,
  raw: number,
  meridiem: 'am' | 'pm' | null,
): void {
  if (!Number.isInteger(raw) || raw < 0 || raw > 23) return;
  if (meridiem === 'am') {
    if (raw <= 12) set.add(raw === 12 ? 0 : raw);
    return;
  }
  if (meridiem === 'pm') {
    if (raw <= 12) set.add(raw === 12 ? 12 : raw + 12);
    else set.add(raw);
    return;
  }
  set.add(raw);
  if (raw >= 1 && raw <= 12) {
    set.add(raw === 12 ? 0 : raw);
    set.add(raw === 12 ? 12 : raw + 12);
  }
}

function meridiemAfter(text: string, end: number): 'am' | 'pm' | null {
  const tail = text.slice(end, end + 24);
  if (/^\s*(?:a\.?\s?m\.?)(?![\p{L}])/iu.test(tail)) return 'am';
  if (/^\s*(?:p\.?\s?m\.?)(?![\p{L}])/iu.test(tail)) return 'pm';
  if (/^\s*de\s+la\s+(?:mañana|madrugada)(?![\p{L}])/iu.test(tail)) return 'am';
  if (/^\s*de\s+la\s+(?:tarde|noche)(?![\p{L}])/iu.test(tail)) return 'pm';
  return null;
}

type HourMention = { index: number; hours: HourCandidates };

/** Every hour-like token the text writes, in 12 h or 24 h form. */
function hourMentions(text: string): HourMention[] {
  const mentions: HourMention[] = [];
  const add = (index: number, raw: string, meridiem: 'am' | 'pm' | null) => {
    const hours: HourCandidates = new Set();
    addRawCandidates(hours, Number(raw), meridiem);
    if (hours.size > 0) mentions.push({ index, hours });
  };

  for (const match of text.matchAll(/(?<![\p{L}\d:])(\d{1,2})\s*:\s*\d{2}(?!\d)/gu)) {
    add(match.index ?? 0, match[1]!, meridiemAfter(text, (match.index ?? 0) + match[0].length));
  }
  for (const match of text.matchAll(/(?<![\p{L}\d])a\s+la?s?\s+(\d{1,2})(?:\s*:\s*\d{2})?/giu)) {
    const hourStart = (match.index ?? 0) + match[0].lastIndexOf(match[1]!);
    add(hourStart, match[1]!, meridiemAfter(text, (match.index ?? 0) + match[0].length));
  }
  for (const match of text.matchAll(/(?<![\p{L}\d])at\s+(\d{1,2})(?:\s*:\s*\d{2})?(?!\d)/giu)) {
    const hourStart = (match.index ?? 0) + match[0].lastIndexOf(match[1]!);
    add(hourStart, match[1]!, meridiemAfter(text, (match.index ?? 0) + match[0].length));
  }
  for (const match of text.matchAll(/(?<![\p{L}\d:])(\d{1,2})\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)(?![\p{L}])/giu)) {
    const meridiem = /^\d{1,2}\s*(?:a\.?\s?m\.?)/iu.test(match[0]) ? 'am' : 'pm';
    add(match.index ?? 0, match[1]!, meridiem);
  }
  for (const match of text.matchAll(/(?<![\p{L}\d:])(\d{1,2})\s*(?:h|hrs?|horas?)(?![\p{L}\d])/giu)) {
    add(match.index ?? 0, match[1]!, null);
  }
  for (const match of text.matchAll(/(?<![\p{L}\d:])(\d{1,2})\s+de\s+la\s+(mañana|madrugada|tarde|noche)(?![\p{L}])/giu)) {
    const meridiem = match[2]!.toLowerCase() === 'tarde' || match[2]!.toLowerCase() === 'noche'
      ? 'pm'
      : 'am';
    add(match.index ?? 0, match[1]!, meridiem);
  }
  return mentions;
}

/** Start of a range offer from its label (formatRange: "de 11:00 a 14:00" or "11:00 to 14:00"); keep aligned with formatRange. */
function rangeStart(range: { label?: string; day?: string }, timeZone: string): string | null {
  if (typeof range.day !== 'string') return null;
  const match = typeof range.label === 'string'
    ? /(?<!\d)(\d{1,2}):(\d{2})\s+(?:a|to)\b/u.exec(range.label)
    : null;
  if (!match) return null;
  const hour = match[1]!.padStart(2, '0');
  const minute = match[2]!;
  const instant = localInstant(`${range.day}T${hour}:${minute}`, timeZone);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
}

type OfferCandidate = { starts_at: string; ms: number; order: number };

function offersCandidates(
  offers: ReplyOffers | null | undefined,
  timeZone: string,
): OfferCandidate[] {
  const candidates: OfferCandidate[] = [];
  const seen = new Set<string>();
  const add = (starts_at: string | null) => {
    if (starts_at === null || starts_at === '') return;
    const ms = Date.parse(starts_at);
    if (!Number.isFinite(ms) || seen.has(starts_at)) return;
    seen.add(starts_at);
    candidates.push({ starts_at, ms, order: candidates.length });
  };
  for (const slot of offers?.slots ?? []) {
    if (typeof slot?.starts_at === 'string') add(slot.starts_at);
  }
  for (const range of offers?.ranges ?? []) add(rangeStart(range, timeZone));
  return candidates;
}

const WEEKDAY_WORDS: Array<{ weekday: number; words: string[] }> = [
  { weekday: 0, words: ['domingo', 'sunday'] },
  { weekday: 1, words: ['lunes', 'monday'] },
  { weekday: 2, words: ['martes', 'tuesday'] },
  { weekday: 3, words: ['miercoles', 'wednesday'] },
  { weekday: 4, words: ['jueves', 'thursday'] },
  { weekday: 5, words: ['viernes', 'friday'] },
  { weekday: 6, words: ['sabado', 'saturday'] },
];

type NamedDays = { numbers: Set<number>; weekdays: Set<number>; relative: boolean };

/** Days the reply names: weekday words, written day numbers (never an hour or a price), and hoy/mañana. */
function namedDays(reply: string, mentions: HourMention[]): NamedDays {
  const folded = reply.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const weekdays = new Set(WEEKDAY_WORDS
    .filter(({ words }) => words.some((word) => new RegExp(`\\b${word}\\b`).test(folded)))
    .map(({ weekday }) => weekday));
  const numbers = new Set<number>();
  for (const match of reply.matchAll(/(?<![\p{L}\d:])(?<!\d[,.])(\d{1,2})(?![\d:])(?![,.]\d)/gu)) {
    const index = match.index ?? 0;
    const end = index + match[0].length;
    if (mentions.some((mention) => mention.index === index)) continue;
    if (/(?:\$\s*|\b(?:las?|at|tipo|sobre|alrededor\s+de)\s+)$/iu.test(reply.slice(Math.max(0, index - 20), index))) continue;
    if (/^\s*(?:%|(?:a\.?\s?m|p\.?\s?m|h|hrs?|horas?|mil|pesos?|mxn|usd|d[oó]lares)(?!\p{L}))/iu.test(reply.slice(end, end + 16))) continue;
    numbers.add(Number(match[1]));
  }
  return {
    numbers,
    weekdays,
    relative: /\b(?:hoy|manana|today|tomorrow)\b/u.test(folded),
  };
}

/**
 * An hour offered on several days keeps only the days the reply names: a written
 * day number decides, else a weekday word. No named day, or hoy/mañana, drops nothing.
 */
function droppedUnnamedDays(
  candidates: readonly OfferCandidate[],
  named: NamedDays,
  timeZone: string,
): Set<OfferCandidate> {
  const dropped = new Set<OfferCandidate>();
  if (named.relative) return dropped;
  const byHour = new Map<number, OfferCandidate[]>();
  for (const candidate of candidates) {
    const hour = localHourOf(candidate.ms, timeZone);
    byHour.set(hour, [...(byHour.get(hour) ?? []), candidate]);
  }
  for (const group of byHour.values()) {
    const days = group.map((candidate) => localDay(candidate.ms, timeZone));
    if (new Set(days).size < 2) continue;
    const byNumber = group.filter((_, index) => named.numbers.has(Number(days[index]!.slice(8))));
    const chosen = byNumber.length > 0
      ? byNumber
      : group.filter((_, index) => named.weekdays.has(
        new Date(`${days[index]!}T00:00:00Z`).getUTCDay(),
      ));
    if (chosen.length === 0) continue;
    for (const candidate of group) {
      if (!chosen.includes(candidate)) dropped.add(candidate);
    }
  }
  return dropped;
}

/**
 * Times the reply actually named: keep only offers whose local hour appears in
 * the reply (12 h or 24 h form), in the order they appear in the reply, max 5.
 */
export function offeredTimesFromReply({
  reply,
  offers,
  timeZone,
}: {
  reply: string;
  offers: ReplyOffers | null | undefined;
  timeZone: string;
}): string[] {
  if (reply.trim() === '') return [];
  const mentions = hourMentions(reply);
  const ordered = offersCandidates(offers, timeZone)
    .map((candidate) => {
      const hour = localHourOf(candidate.ms, timeZone);
      const position = mentions
        .filter((mention) => mention.hours.has(hour))
        .reduce<number | null>((best, mention) =>
          best === null || mention.index < best ? mention.index : best, null);
      return { candidate, position };
    })
    .filter((entry): entry is { candidate: OfferCandidate; position: number } =>
      entry.position !== null)
    .sort((a, b) => a.position - b.position || a.candidate.order - b.candidate.order)
    .map((entry) => entry.candidate);
  const dropped = droppedUnnamedDays(ordered, namedDays(reply, mentions), timeZone);
  return ordered
    .filter((candidate) => !dropped.has(candidate))
    .map((candidate) => candidate.starts_at)
    .slice(0, 5);
}
