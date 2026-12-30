import { describe, expect, it } from 'vitest';
import type { VisitReading } from './visit-reading.ts';
import type { VisitTimeResult } from './visit-time.ts';
import { formatRange } from './scheduling.ts';
import {
  knownDayOf,
  lastOfferedDay,
  nextVisitMove,
  offeredTimesFromReply,
  type VisitMoveHome,
} from './visit-move.ts';

function reading(overrides: Partial<VisitReading> = {}): VisitReading {
  return {
    intent: 'proposes_time',
    mode: 'visit',
    day_kind: 'none',
    weekday: null,
    next_weekday_said: false,
    day_number: null,
    day_number_to: null,
    month: null,
    month_to: null,
    day_limit: 'exact',
    hour: null,
    hour_to: null,
    minute: null,
    meridiem: 'none',
    day_part: 'none',
    time_is_limit: 'exact',
    offer_index: null,
    several_times: false,
    other_timezone: false,
    ...overrides,
  };
}

const ANCHORED: VisitMoveHome = { id: 'home-anchor', anchored: true };
const MENTIONED: VisitMoveHome = { id: 'home-named', anchored: false };

function move(
  input: Partial<VisitReading>,
  resolved: VisitTimeResult,
  home: VisitMoveHome | null = ANCHORED,
) {
  return nextVisitMove({ reading: reading(input), resolved, home });
}

describe('nextVisitMove', () => {
  it('books an exact time, omitting property_id for the anchored home', () => {
    expect(move({}, { kind: 'exact', requested_at: '2026-12-16T10:00' }))
      .toEqual({ move: 'book', requested_at: '2026-12-16T10:00' });
  });

  it('books an exact time with the named home property_id', () => {
    expect(move({}, { kind: 'exact', requested_at: '2026-12-16T10:00' }, MENTIONED))
      .toEqual({
        move: 'book', requested_at: '2026-12-16T10:00', property_id: 'home-named',
      });
  });

  it('returns null for an exact time without a known home', () => {
    expect(move({}, { kind: 'exact', requested_at: '2026-12-16T10:00' }, null)).toBeNull();
  });

  it('offers a resolved window with the day and days capped at 14', () => {
    expect(move({}, { kind: 'window', from_day: '2026-12-20', days: 20 }))
      .toEqual({ move: 'offer', day: '2026-12-20', days: 14 });
    expect(move({}, {
      kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 8, until_hour: 12,
    })).toEqual({
      move: 'offer', day: '2026-12-16', days: 1, from_hour: 8, until_hour: 12,
    });
  });

  it('offers with neither day nor days for an open wish or a time question', () => {
    expect(move({ intent: 'wants_visit' }, { kind: 'open' })).toEqual({ move: 'offer' });
    expect(move({ intent: 'asks_times' }, { kind: 'open' })).toEqual({ move: 'offer' });
    expect(move({ intent: 'accepts_offer' }, { kind: 'open' })).toBeNull();
  });

  it('asks the single unclear question', () => {
    for (const ask of [
      'which_day', 'which_hour', 'which_offer', 'which_time',
    ] as const) {
      expect(move({}, { kind: 'unclear', ask })).toEqual({ move: 'ask', ask });
    }
  });

  it('leaves an other-timezone hour to the free agent', () => {
    expect(move({}, { kind: 'unclear', ask: 'which_timezone' })).toBeNull();
  });

  it('returns null for a call, a booked mention, none, change or cancel', () => {
    expect(move({}, { kind: 'call' })).toBeNull();
    expect(move({}, { kind: 'booked_mention' })).toBeNull();
    expect(move({ intent: 'none' }, { kind: 'none' })).toBeNull();
    expect(move({ intent: 'declines_offer' }, { kind: 'none' })).toBeNull();
    expect(move({ intent: 'change_visit' }, { kind: 'exact', requested_at: '2026-12-16T10:00' }))
      .toBeNull();
    expect(move({ intent: 'cancel_visit' }, { kind: 'exact', requested_at: '2026-12-16T10:00' }))
      .toBeNull();
    expect(move({ intent: 'cancel_visit' }, { kind: 'none' })).toBeNull();
  });
});

describe('knownDayOf', () => {
  const NOW = new Date('2026-12-14T12:00:00Z');
  const ZONE = 'America/Mexico_City';

  it('returns the stated day when the reading names one', () => {
    expect(knownDayOf({
      reading: reading({ day_kind: 'tomorrow' }),
      offered: [],
      now: NOW,
      timeZone: ZONE,
    })).toBe('2026-12-15');
  });

  it('returns undefined when no day is known', () => {
    expect(knownDayOf({
      reading: reading({}),
      offered: [],
      now: NOW,
      timeZone: ZONE,
    })).toBeUndefined();
  });

  it('uses the shared day of the offered times when the reading names none', () => {
    expect(knownDayOf({
      reading: reading({}),
      offered: [
        { starts_at: '2026-12-16T16:00:00.000Z' },
        { starts_at: '2026-12-16T18:00:00.000Z' },
      ],
      now: NOW,
      timeZone: ZONE,
    })).toBe('2026-12-16');
  });
});

describe('offeredTimesFromReply', () => {
  const ZONE = 'America/Mexico_City';
  // Local Mexico City hours: 16:00Z=10:00, 18:00Z=12:00, 23:00Z=17:00.
  const slots = [
    { starts_at: '2026-12-16T16:00:00.000Z', label: '10:00' },
    { starts_at: '2026-12-16T18:00:00.000Z', label: '12:00' },
    { starts_at: '2026-12-16T23:00:00.000Z', label: '17:00' },
  ];

  it('keeps only times whose local hour appears, in reply order', () => {
    expect(offeredTimesFromReply({
      reply: 'Puedo a las 5 de la tarde (17:00) o a las 10:00.',
      offers: { slots },
      timeZone: ZONE,
    })).toEqual([slots[2]!.starts_at, slots[0]!.starts_at]);
  });

  it('matches 12 h am/pm forms and excludes a wrong meridiem', () => {
    expect(offeredTimesFromReply({
      reply: 'A las 10 a. m. o a las 4 de la mañana.',
      offers: { slots },
      timeZone: ZONE,
    })).toEqual([slots[0]!.starts_at]);
  });

  it('returns none when the reply names no offered hour', () => {
    expect(offeredTimesFromReply({
      reply: 'Te comparto los horarios disponibles.',
      offers: { slots },
      timeZone: ZONE,
    })).toEqual([]);
    expect(offeredTimesFromReply({
      reply: 'A las 10:00.',
      offers: null,
      timeZone: ZONE,
    })).toEqual([]);
  });

  it('caps stored times at five', () => {
    const many = Array.from({ length: 7 }, (_, index) => ({
      starts_at: new Date(Date.UTC(2026, 11, 16, 16 + index)).toISOString(),
    }));
    const reply = Array.from({ length: 7 }, (_, index) => {
      const hour = 10 + index;
      return `${hour}:00`;
    }).join(', ');
    expect(offeredTimesFromReply({
      reply,
      offers: { slots: many },
      timeZone: ZONE,
    })).toHaveLength(5);
  });

  it('reads the start of a range label built by formatRange in each language, Spanish offers too after an English reply', () => {
    const range = {
      startsAt: new Date('2026-12-16T17:00:00Z'),
      endsAt: new Date('2026-12-16T20:00:00Z'),
    };
    for (const locale of ['es-MX', 'es-ES', 'en-US']) {
      expect(offeredTimesFromReply({
        reply: 'I can do 11:00.',
        offers: {
          ranges: [{ day: '2026-12-16', label: formatRange(range, locale, ZONE) }],
        },
        timeZone: ZONE,
      })).toEqual(['2026-12-16T17:00:00.000Z']);
    }
  });

  it('reads range labels as their local start hour', () => {
    expect(offeredTimesFromReply({
      reply: 'El miércoles 16 de diciembre, de 11:00 a 14:00.',
      offers: {
        ranges: [{
          day: '2026-12-16',
          label: 'miércoles 16 de diciembre, de 11:00 a 14:00',
        }],
      },
      timeZone: ZONE,
    })).toEqual(['2026-12-16T17:00:00.000Z']);
  });
});

describe('lastOfferedDay', () => {
  const NOW = new Date('2026-12-14T12:00:00Z');
  const ZONE = 'America/Mexico_City';
  const DAY_16 = '2026-12-16T16:00:00.000Z';
  const DAY_16_LATER = '2026-12-16T18:00:00.000Z';
  const DAY_18 = '2026-12-18T16:00:00.000Z';
  const outbound = (offered_times: string[]) => ({
    direction: 'outbound', meta: { offered_times },
  });
  const inbound = { direction: 'inbound', meta: {} };

  it('returns the one future day the newest offer shares', () => {
    expect(lastOfferedDay({
      messages: [inbound, outbound([DAY_16, DAY_16_LATER])],
      now: NOW,
      timeZone: ZONE,
    })).toBe('2026-12-16');
  });

  it('returns undefined when the newest offer spans two days', () => {
    expect(lastOfferedDay({
      messages: [outbound([DAY_16, DAY_18])],
      now: NOW,
      timeZone: ZONE,
    })).toBeUndefined();
  });

  it('returns undefined for an offer on today or a past day', () => {
    expect(lastOfferedDay({
      messages: [outbound(['2026-12-14T18:00:00.000Z'])],
      now: NOW,
      timeZone: ZONE,
    })).toBeUndefined();
    expect(lastOfferedDay({
      messages: [outbound(['2026-12-10T18:00:00.000Z'])],
      now: NOW,
      timeZone: ZONE,
    })).toBeUndefined();
  });

  it('uses the newest offer and never an older one', () => {
    expect(lastOfferedDay({
      messages: [outbound([DAY_16]), inbound, outbound([DAY_18])],
      now: NOW,
      timeZone: ZONE,
    })).toBe('2026-12-18');
    expect(lastOfferedDay({
      messages: [outbound([DAY_16]), inbound, outbound(['2026-12-14T18:00:00.000Z'])],
      now: NOW,
      timeZone: ZONE,
    })).toBeUndefined();
  });
});

describe('offeredTimesFromReply named days', () => {
  const ZONE = 'America/Mexico_City';
  // 10:00 local on Wed 16, Fri 18 and Wed 23 of December 2026.
  const WED_16 = '2026-12-16T16:00:00.000Z';
  const FRI_18 = '2026-12-18T16:00:00.000Z';
  const WED_23 = '2026-12-23T16:00:00.000Z';
  const offers = { slots: [{ starts_at: WED_16 }, { starts_at: FRI_18 }, { starts_at: WED_23 }] };
  const stored = (reply: string, slots = offers) =>
    offeredTimesFromReply({ reply, offers: slots, timeZone: ZONE });

  it('a weekday word keeps the offers on that weekday, a week apart both', () => {
    expect(stored('El miércoles a las 10:00.')).toEqual([WED_16, WED_23]);
    expect(stored('El viernes a las 10:00.')).toEqual([FRI_18]);
  });

  it('a written day number decides over a weekday word', () => {
    expect(stored('El 23 a las 10:00.')).toEqual([WED_23]);
    expect(stored('El miércoles 23 a las 10:00.')).toEqual([WED_23]);
  });

  it('reads English and ignores accents and case', () => {
    expect(stored('FRIDAY at 10 am?')).toEqual([FRI_18]);
    expect(stored('Wednesday the 23rd at 10 am.')).toEqual([WED_23]);
    expect(stored('EL MIERCOLES A LAS 10:00.')).toEqual([WED_16, WED_23]);
  });

  it('keeps every offer of the hour when the reply names no day', () => {
    expect(stored('A las 10:00 tengo lugar.')).toEqual([WED_16, FRI_18, WED_23]);
  });

  it('keeps every offer of the hour when the reply says hoy or mañana', () => {
    expect(stored('Mañana a las 10:00 o el viernes a las 10:00.')).toEqual([WED_16, FRI_18, WED_23]);
  });

  it('a price or an hour equal to a day number names no day', () => {
    expect(stored('El viernes a las 10:00, cuesta $23.')).toEqual([FRI_18]);
    expect(stored('El viernes a las 10:00, quizá a las 23:00.')).toEqual([FRI_18]);
  });

  it('an hour offered on one day is unchanged', () => {
    const single = { slots: [{ starts_at: WED_16 }] };
    expect(stored('El viernes a las 10:00.', single)).toEqual([WED_16]);
  });
});

describe('online meetings in nextVisitMove', () => {
  const exact = { kind: 'exact' as const, requested_at: '2033-05-10T10:00' };

  it('books an online exact time with no home, as mode online', () => {
    expect(nextVisitMove({
      reading: reading({ mode: 'online' }),
      resolved: exact,
      home: null,
    })).toEqual({ move: 'book', requested_at: '2033-05-10T10:00', mode: 'online' });
  });

  it('still needs a home for an in-person visit at an exact time', () => {
    expect(nextVisitMove({ reading: reading({ mode: 'visit' }), resolved: exact, home: null })).toBeNull();
  });

  it('never books a phone call, even with a time', () => {
    expect(nextVisitMove({
      reading: reading({ mode: 'call' }),
      resolved: { kind: 'call' },
      home: { id: 'home-1', anchored: true },
    })).toBeNull();
  });
});
