import { resolveNoticeMinutes, type AssistantKnobs } from '@temari/contracts';
import {
  CommandError,
  executeQuery,
  findOpenSlots,
  loadAppointment,
  type CommandContext,
  type Db,
} from '@temari/core';
import { z } from 'zod';
import type { LeadLanguage } from './language.ts';
import {
  formatRange,
  formatSlot,
  localDay,
  localInstant,
  nextDay,
  pickOffers,
  snapRequest,
  zoneLabel,
  type MergedRange,
  type Slot,
} from './scheduling.ts';

type OpenSlot = { startsAt: Date; endsAt: Date };

export const findSlotsInput = z.object({
  days: z.int().min(1).max(14).optional().describe(
    'Cuántos días buscar desde day (o desde ahora si no hay day); 1 a 14. Para "la próxima semana" usa day = el lunes y days = 7.',
  ),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe(
    'Primer día local a buscar, en formato YYYY-MM-DD. Con days, la ventana cubre desde ese día por esa cantidad de días.',
  ),
});

type FindSlotsInput = z.infer<typeof findSlotsInput>;

/** Code-only hour bounds; never part of the model's find_slots schema. */
type FindSlotsOptions = FindSlotsInput & {
  from_hour?: number;
  until_hour?: number;
};

type OfferPayload = {
  slots?: Array<{ label: string; starts_at: string }>;
  ranges?: Array<{ label: string; day: string }>;
  more_available?: true;
};

/** The calendar a visit sits on: its id (null = default) and the calendar's own timezone. */
export type VisitCalendar = { calendarId: string | null; timeZone: string };

/**
 * A visit or online meeting as the confirmations read it: its times, the response timezone its hour is
 * written in, and whether that zone is named after the hour (it differs from the calendar's, or the lead named another place).
 */
export type VisitSlot = Slot & { timeZone: string; online: boolean; zoneTagged: boolean };

export type OwnVisit = {
  startsAt: Date;
  endsAt: Date;
  propertyName: string | null;
  online: boolean;
} & VisitCalendar;

/** Shared booking helpers used by both the reply run and the listening run. */
export function createVisitHelpers(input: {
  db: Db;
  accountId: string;
  leadId: string;
  readCtx: CommandContext;
  /** The agent's calendar: its slots (null = account default). */
  calendarId: string | null;
  /** The response timezone: the zone the lead's days and hours are read and labeled in. */
  timeZone: string;
  locale: string;
  knobs: AssistantKnobs;
}) {
  const { db, accountId, leadId, readCtx, calendarId, timeZone, locale, knobs } = input;

  const noticeMinutes = resolveNoticeMinutes(knobs);
  const noticeStart = () => new Date(Date.now() + noticeMinutes * 60_000);

  /** Range offers need every slot of the window; one/three only the first few. */
  const rangeOffers = () => knobs.offers === 'five' || knobs.offers === 'full_day';

  /** Tool payload in the offers mode's shape: discrete slots for `one`/`three`,
   * merged ranges for `five`/`full_day`. Labels in the lead's locale and the
   * response timezone. In `one`/`three`, `more_available` when the searched window
   * already shows more distinct starts than returned: `offerSlots` stops
   * early, so the rows in hand are enough to know, without searching more. */
  function offersPayload(slots: OpenSlot[], day?: string, zone = timeZone): OfferPayload {
    const mode = knobs.offers;
    const offers = pickOffers(slots, mode, zone, day ? { day } : {});
    if (mode === 'one' || mode === 'three') {
      const offered = offers as Slot[];
      const starts = new Set(slots
        .filter((slot) => day === undefined || localDay(slot.startsAt.getTime(), zone) === day)
        .map((slot) => slot.startsAt.getTime()));
      return {
        slots: offered.map((slot) => ({
          label: formatSlot(slot, locale, zone),
          starts_at: slot.startsAt.toISOString(),
        })),
        ...(starts.size > offered.length ? { more_available: true as const } : {}),
      };
    }
    return {
      ranges: (offers as MergedRange[]).map((range) => ({
        label: formatRange(range, locale, zone),
        day: range.day,
      })),
    };
  }

  /** Start of a local day as an instant in the response timezone. */
  function dayStartOf(day: string, zone = timeZone): Date {
    return localInstant(`${day}T00:00`, zone);
  }

  function localHourOf(instant: Date): number {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(instant);
    return Number(parts.find((part) => part.type === 'hour')?.value);
  }

  /**
   * One/three offers need distinct start times, so widen the search until every
   * offer exists or the search runs out of rows.
   */
  async function offerSlots(
    search: { from: Date; days: number; until?: Date; durationMinutes: number },
    day: string | undefined,
    wanted: number,
    inHours: (slot: OpenSlot) => boolean,
  ): Promise<OpenSlot[]> {
    for (let limit = 10; ; limit = Math.min(limit * 5, 500)) {
      const slots = await findOpenSlots(db, accountId, { ...search, calendarId, limit });
      const matching = slots.filter((slot) =>
        (day === undefined || localDay(slot.startsAt.getTime(), timeZone) === day)
        && inHours(slot));
      const times = new Set(matching.map((slot) => slot.startsAt.getTime()));
      if (times.size >= wanted || slots.length < limit || limit === 500) return matching;
    }
  }

  /** `find_slots` tool output in the configured offers mode. */
  async function findSlots({ days, day, from_hour, until_hour }: FindSlotsOptions): Promise<OfferPayload> {
    const inHours = (slot: OpenSlot): boolean => {
      if (from_hour === undefined && until_hour === undefined) return true;
      const hour = localHourOf(slot.startsAt);
      return (from_hour === undefined || hour >= from_hour)
        && (until_hour === undefined || hour < until_hour);
    };
    // A day-scoped search must reach that day: core applies the row limit
    // before the day filter, so earlier days would otherwise starve it. The
    // window ends at the next local midnight, so a 25-hour DST day keeps its
    // last hour. With both `day` and `days`, the window spans `days` local
    // days from `day` and offers come from the whole window (full_day still
    // returns one day: the first with free time, via pickOffers).
    const windowed = day !== undefined && days !== undefined;
    const from = day
      ? new Date(Math.max(dayStartOf(day).getTime(), noticeStart().getTime()))
      : noticeStart();
    let until: Date | null = null;
    if (day) {
      let endDay = day;
      for (let i = 0; i < (windowed ? days : 1); i += 1) endDay = nextDay(endDay);
      until = dayStartOf(endDay);
    }
    const scopedDay = windowed ? undefined : day;
    const slots = rangeOffers()
      ? (await findOpenSlots(db, accountId, {
          calendarId, from, days: days ?? 7, durationMinutes: 60, limit: 500,
          ...(until ? { until } : {}),
        })).filter(inHours)
      : await offerSlots(
          {
            from, days: windowed ? days : day ? 2 : days ?? 7, durationMinutes: 60,
            ...(until ? { until } : {}),
          },
          scopedDay,
          knobs.offers === 'one' ? 1 : 3,
          inHours,
        );
    return offersPayload(slots, scopedDay);
  }

  /**
   * Snaps a local requested time onto real availability (shared by booking and
   * rescheduling). The hour is read in the response timezone; a visit being moved is
   * excluded from the overlap count and searched on its own calendar, so a move keeps it.
   */
  async function snapVisit(
    requested_at: string,
    durationMinutes: number,
    excludeActivityId?: string,
    onCalendar: { calendarId: string | null } = { calendarId },
  ): Promise<
    | { ok: true; startsAt: Date; endsAt: Date }
    | { ok: false; error: 'not_available'; options: OfferPayload }
  > {
    const zone = timeZone;
    const requested = localInstant(requested_at, zone);
    const day = requested_at.slice(0, 10);
    const dayStart = dayStartOf(day, zone);
    // Probes reach −15 and +60 min, so the snap window opens an hour earlier.
    const snapFrom = new Date(Math.max(
      requested.getTime() - 3_600_000,
      noticeStart().getTime(),
    ));
    const slots = await findOpenSlots(db, accountId, {
      calendarId: onCalendar.calendarId,
      from: snapFrom,
      days: 1,
      durationMinutes,
      limit: 500,
      ...(excludeActivityId === undefined ? {} : { excludeActivityId }),
    });
    const snapped = snapRequest(requested, slots, durationMinutes);
    if (!snapped) {
      // Nothing fits: the day's offers (or the next day's) give the model
      // real alternatives to offer again.
      const daySlots = await findOpenSlots(db, accountId, {
        calendarId: onCalendar.calendarId,
        from: new Date(Math.max(dayStart.getTime(), noticeStart().getTime())),
        days: 3,
        durationMinutes,
        limit: 500,
        ...(excludeActivityId === undefined ? {} : { excludeActivityId }),
      });
      let options = offersPayload(daySlots, day, zone);
      const empty = knobs.offers === 'one' || knobs.offers === 'three'
        ? (options.slots ?? []).length === 0
        : (options.ranges ?? []).length === 0;
      if (empty) options = offersPayload(daySlots, nextDay(day), zone);
      return { ok: false, error: 'not_available', options };
    }
    return {
      ok: true,
      startsAt: snapped.startsAt,
      endsAt: new Date(snapped.startsAt.getTime() + durationMinutes * 60_000),
    };
  }

  /** An upcoming scheduled visit of this lead, or null when it is another lead's, past or not scheduled. */
  async function ownUpcomingVisit(activityId: string): Promise<OwnVisit | null> {
    let output: unknown;
    try {
      output = await executeQuery(db, 'lead.get', { lead_id: leadId }, readCtx);
    } catch (error) {
      if (error instanceof CommandError) return null;
      throw error;
    }
    const appointments = (output as {
      appointments: Array<{
        id: string;
        starts_at: string;
        ends_at: string | null;
        property_name: string | null;
      }>;
    }).appointments;
    const found = appointments.find((appointment) => appointment.id === activityId);
    if (!found) return null;
    const startsAt = new Date(found.starts_at);
    if (startsAt.getTime() <= Date.now()) return null;
    const row = await loadAppointment(db, accountId, activityId);
    if (!row) return null;
    return {
      startsAt,
      endsAt: found.ends_at === null
        ? new Date(startsAt.getTime() + 3_600_000)
        : new Date(found.ends_at),
      propertyName: found.property_name,
      online: row.mode === 'online',
      calendarId: row.calendarId,
      timeZone: row.calendarTimezone,
    };
  }

  return {
    findSlots,
    snapVisit,
    ownUpcomingVisit,
  };
}

export function textLocale<L extends string>(language: LeadLanguage, accountLocale: L): 'en-US' | L {
  return language === 'en' ? 'en-US' : accountLocale;
}

/**
 * Confirmation words per meeting mode. An online meeting has no link yet at
 * booking: the link is sent later, so the booking line says so.
 */
const WORDS = {
  visit: {
    es: { booked: 'Visita agendada', rescheduled: 'Visita reagendada', cancelled: 'Visita cancelada' },
    en: { booked: 'Visit booked', rescheduled: 'Visit rescheduled', cancelled: 'Visit cancelled' },
  },
  online: {
    es: { booked: 'Reunión en línea agendada', rescheduled: 'Reunión en línea reagendada', cancelled: 'Reunión en línea cancelada' },
    en: { booked: 'Online meeting booked', rescheduled: 'Online meeting rescheduled', cancelled: 'Online meeting cancelled' },
  },
} as const;

const LINK_LATER = {
  es: ' Te enviaremos el enlace por aquí.',
  en: ' We will send you the link here.',
} as const;

/** The slot's label in the response timezone, with the zone's name after the hour when the zone is named. */
function slotLabel(slot: Slot, leadLocale: string, timeZone: string, language: LeadLanguage, zoneTagged: boolean): string {
  const label = formatSlot(slot, leadLocale, timeZone);
  return zoneTagged ? `${label} (${zoneLabel(slot.startsAt, timeZone, language === 'en' ? 'en' : 'es')})` : label;
}

export function bookedConfirmation(
  slot: Slot,
  propertyName: string | null,
  locale: string,
  timeZone: string,
  language: LeadLanguage,
  online = false,
  zoneTagged = false,
): string {
  const leadLocale = textLocale(language, locale);
  const suffix = propertyName === null ? '' : `, ${propertyName}`;
  const lang = language === 'en' ? 'en' : 'es';
  const later = online ? LINK_LATER[lang] : '';
  return `${WORDS[online ? 'online' : 'visit'][lang].booked}: ${slotLabel(slot, leadLocale, timeZone, language, zoneTagged)}${suffix}.${later}`;
}

export function rescheduledConfirmation(
  slot: Slot,
  locale: string,
  timeZone: string,
  language: LeadLanguage,
  online = false,
  zoneTagged = false,
): string {
  const leadLocale = textLocale(language, locale);
  const lang = language === 'en' ? 'en' : 'es';
  return `${WORDS[online ? 'online' : 'visit'][lang].rescheduled}: ${slotLabel(slot, leadLocale, timeZone, language, zoneTagged)}.`;
}

export function cancelledConfirmation(
  slot: Slot,
  locale: string,
  timeZone: string,
  language: LeadLanguage,
  online = false,
  zoneTagged = false,
): string {
  const leadLocale = textLocale(language, locale);
  const lang = language === 'en' ? 'en' : 'es';
  return `${WORDS[online ? 'online' : 'visit'][lang].cancelled}: ${slotLabel(slot, leadLocale, timeZone, language, zoneTagged)}.`;
}
