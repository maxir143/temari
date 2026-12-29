// Pure scheduling helpers: merge free time, format it for the lead, pick
// offers and snap a requested time onto real availability. No db, no IO.
// Input slots have the same shape as core `OpenSlot` (60-min slots on any minute grid).

export type Slot = { startsAt: Date; endsAt: Date };
export type MergedRange = { startsAt: Date; endsAt: Date; day: string };

const PROBE_OFFSETS_MIN = [0, 15, -15, 30, 45, 60] as const;

export function localDay(t: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(t));
}

// Offset (ms) to add to a UTC instant to get local wall-clock time in `timeZone`.
export function tzOffsetMs(t: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - t;
}

/** Instant of a local wall-clock "YYYY-MM-DDTHH:mm" in `timeZone`; the second
 * pass absorbs DST between the guess and the real offset. */
export function localInstant(local: string, timeZone: string): Date {
  const asUtc = Date.parse(`${local}:00Z`);
  return new Date(asUtc - tzOffsetMs(asUtc - tzOffsetMs(asUtc, timeZone), timeZone));
}

// Instant (ms) where local wall-clock time `day` 00:00 starts in `timeZone`.
// Second pass absorbs DST shifts between the guess and the real midnight.
function dayStartMs(day: string, timeZone: string): number {
  const guess = Date.parse(`${day}T00:00:00Z`);
  return guess - tzOffsetMs(guess - tzOffsetMs(guess, timeZone), timeZone);
}

export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** Union of free time, merged when overlapping or touching,
 * never across a local day, sorted. */
export function mergeRanges(slots: Slot[], timeZone: string): MergedRange[] {
  const sorted = [...slots]
    .filter((s) => s.endsAt.getTime() > s.startsAt.getTime())
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.endsAt.getTime() - b.endsAt.getTime());
  const union: Array<{ s: number; e: number }> = [];
  for (const slot of sorted) {
    const s = slot.startsAt.getTime();
    const e = slot.endsAt.getTime();
    const last = union[union.length - 1];
    if (last && s <= last.e) {
      if (e > last.e) last.e = e;
    } else {
      union.push({ s, e });
    }
  }
  const ranges: MergedRange[] = [];
  for (const { s, e } of union) {
    let cur = s;
    while (cur < e) {
      const day = localDay(cur, timeZone);
      let nextStart = dayStartMs(nextDay(day), timeZone);
      if (nextStart <= cur) nextStart = cur + 60_000; // guard: pathological tz, keep progress
      const end = Math.min(e, nextStart);
      ranges.push({ startsAt: new Date(cur), endsAt: new Date(end), day });
      cur = end;
    }
  }
  return ranges;
}

/** Local date words in the language's format: en-US keeps its natural comma, Spanish stays "weekday day de month". */
export function formatDay(t: number, locale: string, timeZone: string): string {
  if (locale.toLowerCase().startsWith('en')) {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(new Date(t));
  }
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).formatToParts(new Date(t));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday')} ${get('day')} de ${get('month')}`;
}

function dateWords(t: number, locale: string, timeZone: string): string {
  return formatDay(t, locale, timeZone);
}

export function clock(t: number, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(t));
}

/**
 * e.g. "martes 16 de diciembre, de 11:00 a 14:00" (24h); en-US: "Tuesday, December 16, 11:00 to 14:00".
 * visit-move.ts rangeStart reads the start hour from this label: keep both aligned.
 */
export function formatRange(
  range: { startsAt: Date; endsAt: Date },
  locale: string,
  timeZone: string,
): string {
  const from = clock(range.startsAt.getTime(), locale, timeZone);
  const to = clock(range.endsAt.getTime(), locale, timeZone);
  if (locale.toLowerCase().startsWith('en')) {
    return `${dateWords(range.startsAt.getTime(), locale, timeZone)}, ${from} to ${to}`;
  }
  return `${dateWords(range.startsAt.getTime(), locale, timeZone)}, de ${from} a ${to}`;
}

/** e.g. "martes 16 de diciembre, 11:00". */
export function formatSlot(slot: Slot, locale: string, timeZone: string): string {
  return `${dateWords(slot.startsAt.getTime(), locale, timeZone)}, ${clock(slot.startsAt.getTime(), locale, timeZone)}`;
}

/**
 * The zone as a place in the reader's language ("hora de España", "Spain time"), from the
 * first locale whose short generic name reads as a place; a zone with none (UTC) keeps its GMT offset.
 */
export function zoneLabel(t: Date, timeZone: string, language: 'es' | 'en'): string {
  const locales = language === 'en' ? ['en', 'en-GB', 'en-AU', 'en-IN'] : ['es', 'es-MX', 'es-AR', 'es-US'];
  for (const locale of locales) {
    const name = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'shortGeneric' })
      .formatToParts(t)
      .find((part) => part.type === 'timeZoneName')?.value ?? '';
    if (language === 'es' && name.startsWith('hora')) return name;
    if (language === 'en' && name.endsWith(' Time')) return name.replace(/ Time$/, ' time');
  }
  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
    .formatToParts(t)
    .find((part) => part.type === 'timeZoneName');
  return offset?.value ?? timeZone;
}

export type OffersMode = 'one' | 'three' | 'five' | 'full_day';
export type Offer = Slot | MergedRange;

/** `one`/`three` → first N discrete slots, deduplicated by start time. `five`
 * → first 5 merged ranges. `full_day` → all merged ranges of the earliest day
 * that has any (ceiling 24). Optional `day` (YYYY-MM-DD local) restricts to that day. */
export function pickOffers(
  slots: Slot[],
  mode: OffersMode,
  timeZone: string,
  opts: { day?: string } = {},
): Offer[] {
  if (mode === 'one' || mode === 'three') {
    const n = mode === 'one' ? 1 : 3;
    // Stable sort by time only: at equal starts the first in input order wins.
    const sorted = [...slots].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const seen = new Set<number>();
    const out: Slot[] = [];
    for (const slot of sorted) {
      if (opts.day && localDay(slot.startsAt.getTime(), timeZone) !== opts.day) continue;
      if (seen.has(slot.startsAt.getTime())) continue;
      seen.add(slot.startsAt.getTime());
      out.push(slot);
      if (out.length === n) break;
    }
    return out;
  }
  const ranges = mergeRanges(slots, timeZone);
  const filtered = opts.day ? ranges.filter((r) => r.day === opts.day) : ranges;
  if (mode === 'five') return filtered.slice(0, 5);
  const day = opts.day ?? filtered[0]?.day;
  return day ? filtered.filter((r) => r.day === day).slice(0, 24) : [];
}

/** Probe requested time at offsets 0, +15, -15, +30, +45, +60 min (tie goes
 * later: a lead can be late, rarely early). First offset where the free-time
 * union contains `[start, start+visit]` wins. None → null. */
export function snapRequest(
  requestedAt: Date,
  slots: Slot[],
  visitMinutes = 60,
): { startsAt: Date } | null {
  const sorted = slots
    .filter((slot) => slot.endsAt.getTime() > slot.startsAt.getTime())
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()
      || a.endsAt.getTime() - b.endsAt.getTime());
  const free: Array<{ s: number; e: number }> = [];
  for (const slot of sorted) {
    const s = slot.startsAt.getTime();
    const e = slot.endsAt.getTime();
    const last = free[free.length - 1];
    if (last && s <= last.e) {
      if (e > last.e) last.e = e;
    } else {
      free.push({ s, e });
    }
  }
  const visit = visitMinutes * 60_000;
  for (const offsetMin of PROBE_OFFSETS_MIN) {
    const start = requestedAt.getTime() + offsetMin * 60_000;
    if (free.some((range) => range.s <= start && start + visit <= range.e)) {
      return { startsAt: new Date(start) };
    }
  }
  return null;
}
