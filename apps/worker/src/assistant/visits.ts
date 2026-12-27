import { resolveNoticeMinutes, type AssistantKnobs } from '@temari/contracts';
import {
  CommandError,
  executeQuery,
  findOpenSlots,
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

type OwnVisit = {
  startsAt: Date;
  endsAt: Date;
  propertyName: string | null;
};

/** Shared booking helpers used by both the reply run and the listening run. */
export function createVisitHelpers(input: {
  db: Db;
  accountId: string;
  leadId: string;
  readCtx: CommandContext;
  timeZone: string;
  locale: string;
  knobs: AssistantKnobs;
}) {
  const { db, accountId, leadId, readCtx, timeZone, locale, knobs } = input;

  const noticeMinutes = resolveNoticeMinutes(knobs);
  const noticeStart = () => new Date(Date.now() + noticeMinutes * 60_000);

  /** Range offers need every slot of the window; one/three only the first few. */
  const rangeOffers = () => knobs.offers === 'five' || knobs.offers === 'full_day';

  /** Tool payload in the offers mode's shape: discrete slots for `one`/`three`,
   * merged ranges for `five`/`full_day`. Labels in the account's locale and
   * timezone. In `one`/`three`, `more_available` when the searched window
   * already shows more distinct starts than returned: `offerSlots` stops
   * early, so the rows in hand are enough to know, without searching more. */
  function offersPayload(slots: OpenSlot[], day?: string): OfferPayload {
    const mode = knobs.offers;
    const offers = pickOffers(slots, mode, timeZone, day ? { day } : {});
    if (mode === 'one' || mode === 'three') {
      const offered = offers as Slot[];
      const starts = new Set(slots
        .filter((slot) => day === undefined || localDay(slot.startsAt.getTime(), timeZone) === day)
        .map((slot) => slot.startsAt.getTime()));
      return {
        slots: offered.map((slot) => ({
          label: formatSlot(slot, locale, timeZone),
          starts_at: slot.startsAt.toISOString(),
        })),
        ...(starts.size > offered.length ? { more_available: true as const } : {}),
      };
    }
    return {
      ranges: (offers as MergedRange[]).map((range) => ({
        label: formatRange(range, locale, timeZone),
        day: range.day,
      })),
    };
  }

  /** Start of a local day as an instant in the account timezone. */
  function dayStartOf(day: string): Date {
    return localInstant(`${day}T00:00`, timeZone);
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
      const slots = await findOpenSlots(db, accountId, { ...search, limit });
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
          from, days: days ?? 7, durationMinutes: 60, limit: 500,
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
   * rescheduling). A visit being moved is excluded from the overlap count.
   */
  async function snapVisit(
    requested_at: string,
    durationMinutes: number,
    excludeActivityId?: string,
  ): Promise<
    | { ok: true; startsAt: Date; endsAt: Date }
    | { ok: false; error: 'not_available'; options: OfferPayload }
  > {
    const requested = localInstant(requested_at, timeZone);
    const day = requested_at.slice(0, 10);
    const dayStart = dayStartOf(day);
    // Probes reach −15 and +60 min, so the snap window opens an hour earlier.
    const snapFrom = new Date(Math.max(
      requested.getTime() - 3_600_000,
      noticeStart().getTime(),
    ));
    const slots = await findOpenSlots(db, accountId, {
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
        from: new Date(Math.max(dayStart.getTime(), noticeStart().getTime())),
        days: 3,
        durationMinutes,
        limit: 500,
        ...(excludeActivityId === undefined ? {} : { excludeActivityId }),
      });
      let options = offersPayload(daySlots, day);
      const empty = knobs.offers === 'one' || knobs.offers === 'three'
        ? (options.slots ?? []).length === 0
        : (options.ranges ?? []).length === 0;
      if (empty) options = offersPayload(daySlots, nextDay(day));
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
    return {
      startsAt,
      endsAt: found.ends_at === null
        ? new Date(startsAt.getTime() + 3_600_000)
        : new Date(found.ends_at),
      propertyName: found.property_name,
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

export function bookedConfirmation(
  slot: Slot,
  propertyName: string | null,
  locale: string,
  timeZone: string,
  language: LeadLanguage,
): string {
  const leadLocale = textLocale(language, locale);
  const suffix = propertyName === null ? '' : `, ${propertyName}`;
  if (language === 'en') {
    return `Visit booked: ${formatSlot(slot, leadLocale, timeZone)}${suffix}.`;
  }
  return `Visita agendada: ${formatSlot(slot, leadLocale, timeZone)}${suffix}.`;
}

export function rescheduledConfirmation(
  slot: Slot,
  locale: string,
  timeZone: string,
  language: LeadLanguage,
): string {
  const leadLocale = textLocale(language, locale);
  if (language === 'en') {
    return `Visit rescheduled: ${formatSlot(slot, leadLocale, timeZone)}.`;
  }
  return `Visita reagendada: ${formatSlot(slot, leadLocale, timeZone)}.`;
}

export function cancelledConfirmation(
  slot: Slot,
  locale: string,
  timeZone: string,
  language: LeadLanguage,
): string {
  const leadLocale = textLocale(language, locale);
  if (language === 'en') {
    return `Visit cancelled: ${formatSlot(slot, leadLocale, timeZone)}.`;
  }
  return `Visita cancelada: ${formatSlot(slot, leadLocale, timeZone)}.`;
}
