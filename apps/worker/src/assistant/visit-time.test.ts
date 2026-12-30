import { describe, expect, it } from 'vitest';
import type { VisitReading } from './visit-reading.ts';
import { chosenOfferIsAmbiguous, hourBoundsWithoutDay, resolveVisitTime, type VisitTimeResult } from './visit-time.ts';

const ZONES = ['America/Mexico_City', 'Europe/Madrid'] as const;
type Zone = (typeof ZONES)[number];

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

// 09:00 local on 2026-12-15 (Tuesday) in both zones.
function nowAt(zone: Zone, day = '2026-12-15'): Date {
  return new Date(zone === 'America/Mexico_City'
    ? `${day}T15:00:00.000Z`
    : `${day}T08:00:00.000Z`);
}

const OFFERS = {
  'America/Mexico_City': {
    dec15_08: '2026-12-15T14:00:00.000Z',
    dec16_10: '2026-12-16T16:00:00.000Z',
    dec16_15: '2026-12-16T21:00:00.000Z',
    dec18_10: '2026-12-18T16:00:00.000Z',
  },
  'Europe/Madrid': {
    dec15_08: '2026-12-15T07:00:00.000Z',
    dec16_10: '2026-12-16T09:00:00.000Z',
    dec16_15: '2026-12-16T14:00:00.000Z',
    dec18_10: '2026-12-18T09:00:00.000Z',
  },
} as const;

type OfferKey = keyof (typeof OFFERS)[Zone];

function offers(zone: Zone, keys: OfferKey[]) {
  return keys.map((key) => ({ starts_at: OFFERS[zone][key] }));
}

function table(
  cases: Array<[string, Partial<VisitReading>, VisitTimeResult]>,
) {
  it.each(ZONES.flatMap((zone) => cases.map(([label, input, expected]) => ({
    zone, label, input, expected,
  }))))(`$zone: $label`, ({ zone, input, expected }) => {
    expect(resolveVisitTime(reading(input), {
      now: nowAt(zone),
      timeZone: zone,
      offered: [],
    })).toEqual(expected);
  });
}

function tableWithOffers(
  cases: Array<[string, Partial<VisitReading>, OfferKey[], VisitTimeResult]>,
) {
  it.each(ZONES.flatMap((zone) => cases.map(([label, input, keys, expected]) => ({
    zone, label, input, keys, expected,
  }))))(`$zone: $label`, ({ zone, input, keys, expected }) => {
    expect(resolveVisitTime(reading(input), {
      now: nowAt(zone),
      timeZone: zone,
      offered: offers(zone, keys),
    })).toEqual(expected);
  });
}

describe('hour rules', () => {
  table([
    ['5 without meridiem is 17:00', { day_kind: 'tomorrow', hour: 5 }, { kind: 'exact', requested_at: '2026-12-16T17:00' }],
    ['3 without meridiem is 15:00', { day_kind: 'tomorrow', hour: 3 }, { kind: 'exact', requested_at: '2026-12-16T15:00' }],
    ['7 without meridiem is 19:00', { day_kind: 'tomorrow', hour: 7 }, { kind: 'exact', requested_at: '2026-12-16T19:00' }],
    ['8 without meridiem is 08:00', { day_kind: 'tomorrow', hour: 8 }, { kind: 'exact', requested_at: '2026-12-16T08:00' }],
    ['11 without meridiem is 11:00', { day_kind: 'tomorrow', hour: 11 }, { kind: 'exact', requested_at: '2026-12-16T11:00' }],
    ['12 is noon', { day_kind: 'tomorrow', hour: 12 }, { kind: 'exact', requested_at: '2026-12-16T12:00' }],
    ['13 is as written', { day_kind: 'tomorrow', hour: 13 }, { kind: 'exact', requested_at: '2026-12-16T13:00' }],
    ['23 is as written', { day_kind: 'tomorrow', hour: 23 }, { kind: 'exact', requested_at: '2026-12-16T23:00' }],
    ['0 is as written', { day_kind: 'tomorrow', hour: 0 }, { kind: 'exact', requested_at: '2026-12-16T00:00' }],
    ['minute is copied', { day_kind: 'tomorrow', hour: 5, minute: 30 }, { kind: 'exact', requested_at: '2026-12-16T17:30' }],
    ['written pm wins', { day_kind: 'tomorrow', hour: 8, meridiem: 'pm' }, { kind: 'exact', requested_at: '2026-12-16T20:00' }],
    ['written am wins', { day_kind: 'tomorrow', hour: 8, meridiem: 'am' }, { kind: 'exact', requested_at: '2026-12-16T08:00' }],
    ['written am beats 5 pm default', { day_kind: 'tomorrow', hour: 5, meridiem: 'am' }, { kind: 'exact', requested_at: '2026-12-16T05:00' }],
    ['written pm beats 5 pm default', { day_kind: 'tomorrow', hour: 5, meridiem: 'pm' }, { kind: 'exact', requested_at: '2026-12-16T17:00' }],
    ['written am at 12 is midnight', { day_kind: 'tomorrow', hour: 12, meridiem: 'am' }, { kind: 'exact', requested_at: '2026-12-16T00:00' }],
    ['written pm at 12 is noon', { day_kind: 'tomorrow', hour: 12, meridiem: 'pm' }, { kind: 'exact', requested_at: '2026-12-16T12:00' }],
    ['written meridiem beats day part', { day_kind: 'tomorrow', hour: 8, meridiem: 'pm', day_part: 'morning' }, { kind: 'exact', requested_at: '2026-12-16T20:00' }],
    ['evening makes 8 pm', { day_kind: 'tomorrow', hour: 8, day_part: 'evening' }, { kind: 'exact', requested_at: '2026-12-16T20:00' }],
    ['morning makes 5 am', { day_kind: 'tomorrow', hour: 5, day_part: 'morning' }, { kind: 'exact', requested_at: '2026-12-16T05:00' }],
    ['day part does not rewrite 24h hour', { day_kind: 'tomorrow', hour: 14, day_part: 'evening' }, { kind: 'exact', requested_at: '2026-12-16T14:00' }],
  ]);
});

describe('weekday rules', () => {
  table([
    ['next friday', { day_kind: 'weekday', weekday: 'friday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-18T10:00' }],
    ['today with hour ahead', { day_kind: 'weekday', weekday: 'tuesday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-15T10:00' }],
    ['today with hour past moves a week', { day_kind: 'weekday', weekday: 'tuesday', hour: 8 }, { kind: 'exact', requested_at: '2026-12-22T08:00' }],
    ['next_weekday_said same weekday is seven days ahead', { day_kind: 'weekday', weekday: 'tuesday', hour: 10, next_weekday_said: true }, { kind: 'exact', requested_at: '2026-12-22T10:00' }],
    ['next_weekday_said other weekday keeps next', { day_kind: 'weekday', weekday: 'friday', hour: 10, next_weekday_said: true }, { kind: 'exact', requested_at: '2026-12-18T10:00' }],
    ['next monday', { day_kind: 'weekday', weekday: 'monday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-21T10:00' }],
    ['today without hour is today window', { day_kind: 'weekday', weekday: 'tuesday' }, { kind: 'window', from_day: '2026-12-15', days: 1 }],
    ['next_weekday_said without hour is seven days ahead', { day_kind: 'weekday', weekday: 'tuesday', next_weekday_said: true }, { kind: 'window', from_day: '2026-12-22', days: 1 }],
    ['missing weekday name asks which_day', { day_kind: 'weekday' }, { kind: 'unclear', ask: 'which_day' }],
  ]);
});

describe('weekday and day number must agree', () => {
  table([
    ['named weekday with its own number keeps the number', { day_kind: 'weekday', weekday: 'friday', day_number: 18, hour: 10 }, { kind: 'exact', requested_at: '2026-12-18T10:00' }],
    ['named weekday with a later matching number uses the number', { day_kind: 'weekday', weekday: 'friday', day_number: 25, hour: 10 }, { kind: 'exact', requested_at: '2026-12-25T10:00' }],
    ['named weekday with a foreign number asks which_day', { day_kind: 'weekday', weekday: 'friday', day_number: 20, hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['number with its own weekday books that day', { day_kind: 'date', weekday: 'friday', day_number: 18, hour: 10 }, { kind: 'exact', requested_at: '2026-12-18T10:00' }],
    ['number with a foreign weekday asks which_day', { day_kind: 'date', weekday: 'friday', day_number: 20, hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['today with a foreign weekday asks which_day', { day_kind: 'today', weekday: 'friday', hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['today with its own weekday stays today', { day_kind: 'today', weekday: 'tuesday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-15T10:00' }],
    ['tomorrow with a foreign weekday asks which_day', { day_kind: 'tomorrow', weekday: 'tuesday', hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['tomorrow with its own weekday stays tomorrow', { day_kind: 'tomorrow', weekday: 'wednesday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-16T10:00' }],
    ['a named weekday inside a weekend wish is that weekday', { day_kind: 'weekend', weekday: 'saturday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-19T10:00' }],
    ['a named weekday inside a weekend wish without hour is that day', { day_kind: 'weekend', weekday: 'monday' }, { kind: 'window', from_day: '2026-12-21', days: 1 }],
    ['a weekend wish without weekday stays the weekend', { day_kind: 'weekend' }, { kind: 'window', from_day: '2026-12-19', days: 2 }],
  ]);
});

describe('date rules', () => {
  table([
    ['day 20 this month', { day_kind: 'date', day_number: 20, hour: 10 }, { kind: 'exact', requested_at: '2026-12-20T10:00' }],
    ['day 5 rolls to next year', { day_kind: 'date', day_number: 5, hour: 10 }, { kind: 'exact', requested_at: '2027-01-05T10:00' }],
    ['day 31 this month', { day_kind: 'date', day_number: 31, hour: 10 }, { kind: 'exact', requested_at: '2026-12-31T10:00' }],
    ['day 15 today still ahead', { day_kind: 'date', day_number: 15, hour: 10 }, { kind: 'exact', requested_at: '2026-12-15T10:00' }],
    ['day 15 today in the past asks which_day', { day_kind: 'date', day_number: 15, hour: 8 }, { kind: 'unclear', ask: 'which_day' }],
    ['missing day number asks which_day', { day_kind: 'date' }, { kind: 'unclear', ask: 'which_day' }],
    ['earlier month goes to next year', { day_kind: 'date', month: 1, day_number: 5, hour: 10 }, { kind: 'exact', requested_at: '2027-01-05T10:00' }],
    ['same month ahead stays this year', { day_kind: 'date', month: 12, day_number: 20, hour: 10 }, { kind: 'exact', requested_at: '2026-12-20T10:00' }],
    ['feb 30 is impossible', { day_kind: 'date', month: 2, day_number: 30, hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['apr 31 is impossible', { day_kind: 'date', month: 4, day_number: 31, hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['feb 29 is impossible this year', { day_kind: 'date', month: 2, day_number: 29, hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
  ]);

  it.each(ZONES)('skips a month without the day (%s)', (zone) => {
    const now = new Date(zone === 'America/Mexico_City'
      ? '2026-04-20T15:00:00.000Z'
      : '2026-04-20T07:00:00.000Z');
    expect(resolveVisitTime(reading({ day_kind: 'date', day_number: 31, hour: 10 }), {
      now, timeZone: zone, offered: [],
    })).toEqual({ kind: 'exact', requested_at: '2026-05-31T10:00' });
    expect(resolveVisitTime(reading({ day_kind: 'date', day_number: 30, hour: 10 }), {
      now, timeZone: zone, offered: [],
    })).toEqual({ kind: 'exact', requested_at: '2026-04-30T10:00' });
  });
});

describe('day number ranges', () => {
  table([
    ['20 to 22 is a three-day window', { day_kind: 'date', day_number: 20, day_number_to: 22 }, { kind: 'window', from_day: '2026-12-20', days: 3 }],
    ['28 to 3 crosses the month', { day_kind: 'date', day_number: 28, day_number_to: 3 }, { kind: 'window', from_day: '2026-12-28', days: 7 }],
    ['20 to 22 with a month', { day_kind: 'date', month: 12, day_number: 20, day_number_to: 22 }, { kind: 'window', from_day: '2026-12-20', days: 3 }],
    ['20 to 22 at 10 stays a window over those days', { day_kind: 'date', day_number: 20, day_number_to: 22, hour: 10 }, { kind: 'window', from_day: '2026-12-20', days: 3, from_hour: 10, until_hour: 11 }],
    ['20 to 22 at the evening edge has no bounds to offer', { day_kind: 'date', day_number: 20, day_number_to: 22, hour: 21, day_part: 'evening' }, { kind: 'unclear', ask: 'which_hour' }],
    ['20 to 22 in the morning intersects the day part', { day_kind: 'date', day_number: 20, day_number_to: 22, hour: 10, day_part: 'morning', time_is_limit: 'from' }, { kind: 'window', from_day: '2026-12-20', days: 3, from_hour: 10, until_hour: 12 }],
    ['a day range beyond 60 days asks which_day', { day_kind: 'date', month: 3, day_number: 1, day_number_to: 3 }, { kind: 'unclear', ask: 'which_day' }],
    ['a range whose end is impossible asks which_day', { day_kind: 'date', month: 2, day_number: 27, day_number_to: 30 }, { kind: 'unclear', ask: 'which_day' }],
    ['30 Dec to 2 Jan with both months is four days', { day_kind: 'date', month: 12, day_number: 30, month_to: 1, day_number_to: 2 }, { kind: 'window', from_day: '2026-12-30', days: 4 }],
    ['30 to 2 with only the first month rolls into January', { day_kind: 'date', month: 12, day_number: 30, day_number_to: 2 }, { kind: 'window', from_day: '2026-12-30', days: 4 }],
    ['30 to 2 with only the last month starts in the month before', { day_kind: 'date', day_number: 30, month_to: 1, day_number_to: 2 }, { kind: 'window', from_day: '2026-12-30', days: 4 }],
    ['20 to 22 with only the last month is three days in that month', { day_kind: 'date', day_number: 20, month_to: 12, day_number_to: 22 }, { kind: 'window', from_day: '2026-12-20', days: 3 }],
    ['a range whose only written month already started counts from today', { day_kind: 'date', day_number: 10, month_to: 12, day_number_to: 20 }, { kind: 'window', from_day: '2026-12-15', days: 6 }],
    ['28 Jan to 2 Feb with both months crosses a month end', { day_kind: 'date', month: 1, day_number: 28, month_to: 2, day_number_to: 2 }, { kind: 'window', from_day: '2027-01-28', days: 6 }],
  ]);
});

describe('sixty day limit', () => {
  table([
    ['60 days ahead is still a real day', { day_kind: 'date', month: 2, day_number: 13, hour: 10 }, { kind: 'exact', requested_at: '2027-02-13T10:00' }],
    ['61 days ahead asks which_day', { day_kind: 'date', month: 2, day_number: 14, hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['a past month lands next year, too far ahead', { day_kind: 'date', month: 12, day_number: 10, hour: 10 }, { kind: 'unclear', ask: 'which_day' }],
    ['a far date without an hour asks which_day', { day_kind: 'date', month: 5, day_number: 5 }, { kind: 'unclear', ask: 'which_day' }],
  ]);
});

describe('day without hour', () => {
  table([
    ['today', { day_kind: 'today' }, { kind: 'window', from_day: '2026-12-15', days: 1 }],
    ['tomorrow', { day_kind: 'tomorrow' }, { kind: 'window', from_day: '2026-12-16', days: 1 }],
    ['day after tomorrow', { day_kind: 'day_after_tomorrow' }, { kind: 'window', from_day: '2026-12-17', days: 1 }],
    ['morning 8-12', { day_kind: 'tomorrow', day_part: 'morning' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 8, until_hour: 12 }],
    ['afternoon 12-19', { day_kind: 'tomorrow', day_part: 'afternoon' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 12, until_hour: 19 }],
    ['evening 18-21', { day_kind: 'tomorrow', day_part: 'evening' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 18, until_hour: 21 }],
    ['no day part has no hour limits', { day_kind: 'tomorrow', day_part: 'none' }, { kind: 'window', from_day: '2026-12-16', days: 1 }],
    ['today evening', { day_kind: 'today', day_part: 'evening' }, { kind: 'window', from_day: '2026-12-15', days: 1, from_hour: 18, until_hour: 21 }],
  ]);
});

describe('from and until limits', () => {
  table([
    ['from returns window', { day_kind: 'tomorrow', hour: 17, time_is_limit: 'from' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 17 }],
    ['until returns window', { day_kind: 'tomorrow', hour: 17, time_is_limit: 'until' }, { kind: 'window', from_day: '2026-12-16', days: 1, until_hour: 17 }],
    ['from never exact', { day_kind: 'tomorrow', hour: 10, time_is_limit: 'from' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 10 }],
    ['until never exact', { day_kind: 'tomorrow', hour: 10, time_is_limit: 'until' }, { kind: 'window', from_day: '2026-12-16', days: 1, until_hour: 10 }],
    ['from intersects afternoon', { day_kind: 'tomorrow', hour: 17, time_is_limit: 'from', day_part: 'afternoon' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 17, until_hour: 19 }],
    ['until intersects afternoon', { day_kind: 'tomorrow', hour: 15, time_is_limit: 'until', day_part: 'afternoon' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 12, until_hour: 15 }],
    ['from intersects morning', { day_kind: 'tomorrow', hour: 10, time_is_limit: 'from', day_part: 'morning' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 10, until_hour: 12 }],
    ['contradicting bounds ask which_hour', { day_kind: 'tomorrow', hour: 17, time_is_limit: 'from', day_part: 'morning' }, { kind: 'unclear', ask: 'which_hour' }],
    ['a from limit at the day part end asks which_hour', { day_kind: 'tomorrow', hour: 21, time_is_limit: 'from', day_part: 'evening' }, { kind: 'unclear', ask: 'which_hour' }],
    ['an until limit at the day part start asks which_hour', { day_kind: 'tomorrow', hour: 8, time_is_limit: 'until', day_part: 'morning' }, { kind: 'unclear', ask: 'which_hour' }],
  ]);
});

describe('hour ranges', () => {
  table([
    ['3 to 5 is 15:00 to 17:00', { day_kind: 'tomorrow', hour: 3, hour_to: 5 }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 15, until_hour: 17 }],
    ['3 to 8 carries the pm start to the end', { day_kind: 'tomorrow', hour: 3, hour_to: 8 }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 15, until_hour: 20 }],
    ['5 to 8 without meridiem is 17:00 to 20:00', { day_kind: 'tomorrow', hour: 5, hour_to: 8 }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 17, until_hour: 20 }],
    ['8 to 11 de la mañana is 08:00 to 11:00', { day_kind: 'tomorrow', hour: 8, hour_to: 11, meridiem: 'am' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 8, until_hour: 11 }],
    ['11 to 2 de la tarde puts the meridiem on the end', { day_kind: 'tomorrow', hour: 11, hour_to: 2, meridiem: 'pm' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 11, until_hour: 14 }],
    ['11 to 2 de la mañana asks which_hour', { day_kind: 'tomorrow', hour: 11, hour_to: 2, meridiem: 'am' }, { kind: 'unclear', ask: 'which_hour' }],
    ['evening 3 to 8 stays inside 18-21', { day_kind: 'tomorrow', hour: 3, hour_to: 8, day_part: 'evening' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 18, until_hour: 20 }],
    ['a range outside the day part asks which_hour', { day_kind: 'tomorrow', hour: 3, hour_to: 5, meridiem: 'pm', day_part: 'morning' }, { kind: 'unclear', ask: 'which_hour' }],
    ['a range over this week keeps its days', { day_kind: 'this_week', hour: 3, hour_to: 5 }, { kind: 'window', from_day: '2026-12-15', days: 6, from_hour: 15, until_hour: 17 }],
    ['from 3 to 5 with from limit is still a range', { day_kind: 'tomorrow', hour: 3, hour_to: 5, time_is_limit: 'from' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 15, until_hour: 17 }],
    ['equal range ends ask which_hour', { day_kind: 'tomorrow', hour: 3, hour_to: 3, meridiem: 'pm' }, { kind: 'unclear', ask: 'which_hour' }],
    ['a range cut to equal bounds by the day part asks which_hour', { day_kind: 'tomorrow', hour: 7, hour_to: 8, meridiem: 'pm', day_part: 'afternoon' }, { kind: 'unclear', ask: 'which_hour' }],
  ]);

  tableWithOffers([
    ['a range lands on the shared offered day', { hour: 3, hour_to: 5 }, ['dec16_10', 'dec16_15'], { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 15, until_hour: 17 }],
    ['a range with offers on two days asks which_day', { hour: 3, hour_to: 5 }, ['dec16_10', 'dec18_10'], { kind: 'unclear', ask: 'which_day' }],
  ]);
});

describe('day limits', () => {
  table([
    ['weekday after a mismatched date uses the next such weekday', { day_kind: 'weekday', weekday: 'friday', day_number: 20, day_limit: 'after', hour: 10 }, { kind: 'exact', requested_at: '2026-12-25T10:00' }],
    ['weekday after the same weekday date is strictly after that date', { day_kind: 'weekday', weekday: 'monday', day_number: 28, day_limit: 'after', hour: 10 }, { kind: 'exact', requested_at: '2027-01-04T10:00' }],
    ['weekday alone with from is a seven day window from that day', { day_kind: 'weekday', weekday: 'thursday', day_limit: 'from' }, { kind: 'window', from_day: '2026-12-17', days: 7 }],
    ['weekday alone with from and an hour keeps the hour bounds', { day_kind: 'weekday', weekday: 'thursday', day_limit: 'from', hour: 10 }, { kind: 'window', from_day: '2026-12-17', days: 7, from_hour: 10, until_hour: 11 }],
    ['date alone with after is a seven day window from the next day', { day_kind: 'date', day_number: 20, day_limit: 'after' }, { kind: 'window', from_day: '2026-12-21', days: 7 }],
    ['date alone with from and an hour is a window, never exact', { day_kind: 'date', day_number: 20, day_limit: 'from', hour: 10 }, { kind: 'window', from_day: '2026-12-20', days: 7, from_hour: 10, until_hour: 11 }],
    ['date alone with after and an hour is a window, never exact', { day_kind: 'date', day_number: 20, day_limit: 'after', hour: 10 }, { kind: 'window', from_day: '2026-12-21', days: 7, from_hour: 10, until_hour: 11 }],
    ['a weekday after date beyond sixty days asks which_day', { day_kind: 'weekday', weekday: 'friday', month: 2, day_number: 20, day_limit: 'after' }, { kind: 'unclear', ask: 'which_day' }],
    ['a from date beyond sixty days asks which_day', { day_kind: 'date', month: 3, day_number: 1, day_limit: 'from' }, { kind: 'unclear', ask: 'which_day' }],
    ['an after date shifted past sixty days asks which_day', { day_kind: 'date', month: 2, day_number: 13, day_limit: 'after' }, { kind: 'unclear', ask: 'which_day' }],
  ]);
});

describe('week and weekend ranges', () => {
  table([
    ['this_week from today to sunday', { day_kind: 'this_week' }, { kind: 'window', from_day: '2026-12-15', days: 6 }],
    ['this_week afternoon', { day_kind: 'this_week', day_part: 'afternoon' }, { kind: 'window', from_day: '2026-12-15', days: 6, from_hour: 12, until_hour: 19 }],
    ['next_week monday to sunday', { day_kind: 'next_week' }, { kind: 'window', from_day: '2026-12-21', days: 7 }],
    ['next_week morning', { day_kind: 'next_week', day_part: 'morning' }, { kind: 'window', from_day: '2026-12-21', days: 7, from_hour: 8, until_hour: 12 }],
    ['weekend saturday and sunday', { day_kind: 'weekend' }, { kind: 'window', from_day: '2026-12-19', days: 2 }],
    ['this_week from hour', { day_kind: 'this_week', hour: 17, time_is_limit: 'from' }, { kind: 'window', from_day: '2026-12-15', days: 6, from_hour: 17 }],
  ]);

  it.each(ZONES)('handles week boundaries (%s)', (zone) => {
    const sunday = nowAt(zone, '2026-12-13');
    expect(resolveVisitTime(reading({ day_kind: 'this_week' }), {
      now: sunday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-13', days: 1 });
    expect(resolveVisitTime(reading({ day_kind: 'weekend' }), {
      now: sunday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-13', days: 1 });
    expect(resolveVisitTime(reading({ day_kind: 'next_week' }), {
      now: sunday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-14', days: 7 });

    const saturday = nowAt(zone, '2026-12-19');
    expect(resolveVisitTime(reading({ day_kind: 'this_week' }), {
      now: saturday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-19', days: 2 });
    expect(resolveVisitTime(reading({ day_kind: 'weekend' }), {
      now: saturday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-19', days: 2 });
    expect(resolveVisitTime(reading({ day_kind: 'next_week' }), {
      now: saturday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-21', days: 7 });

    const monday = nowAt(zone, '2026-12-14');
    expect(resolveVisitTime(reading({ day_kind: 'this_week' }), {
      now: monday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-14', days: 7 });
    expect(resolveVisitTime(reading({ day_kind: 'next_week' }), {
      now: monday, timeZone: zone, offered: [],
    })).toEqual({ kind: 'window', from_day: '2026-12-21', days: 7 });
  });
});

function tableOn(
  day: string,
  cases: Array<[string, Partial<VisitReading>, VisitTimeResult]>,
) {
  it.each(ZONES.flatMap((zone) => cases.map(([label, input, expected]) => ({
    zone, label, input, expected,
  }))))(`${day} $zone: $label`, ({ zone, input, expected }) => {
    expect(resolveVisitTime(reading(input), {
      now: nowAt(zone, day),
      timeZone: zone,
      offered: [],
    })).toEqual(expected);
  });
}

describe('next weekend and weekdays wishes', () => {
  tableOn('2026-12-14', [
    ['next weekend said on Monday is the coming weekend', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2026-12-19', days: 2 }],
    ['weekdays said on Monday run Monday through Friday', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-12-14', days: 5 }],
    ['weekdays with an hour keep the hour bounds', { day_kind: 'weekdays', hour: 17, time_is_limit: 'from' }, { kind: 'window', from_day: '2026-12-14', days: 5, from_hour: 17 }],
    ['weekdays with an exact hour are a one-hour window per day', { day_kind: 'weekdays', hour: 17 }, { kind: 'window', from_day: '2026-12-14', days: 5, from_hour: 17, until_hour: 18 }],
    ['weekdays with a named Tuesday is that Tuesday', { day_kind: 'weekdays', weekday: 'tuesday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-15T10:00' }],
  ]);

  tableOn('2026-12-17', [
    ['next weekend said on Thursday is the coming weekend', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2026-12-19', days: 2 }],
    ['weekdays said on Thursday are today and Friday', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-12-17', days: 2 }],
    ['weekdays with the afternoon keep the day part', { day_kind: 'weekdays', day_part: 'afternoon' }, { kind: 'window', from_day: '2026-12-17', days: 2, from_hour: 12, until_hour: 19 }],
    ['next weekend with a named Monday is that Monday', { day_kind: 'next_weekend', weekday: 'monday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-21T10:00' }],
  ]);

  tableOn('2026-12-18', [
    ['next weekend said on Friday is the coming weekend', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2026-12-19', days: 2 }],
    ['weekdays said on Friday are next Monday through Friday', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-12-21', days: 5 }],
    ['weekdays with a from hour on Friday keep it', { day_kind: 'weekdays', hour: 10, time_is_limit: 'from' }, { kind: 'window', from_day: '2026-12-21', days: 5, from_hour: 10 }],
  ]);

  tableOn('2026-12-19', [
    ['next weekend said on Saturday is the weekend of next week', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2026-12-26', days: 2 }],
    ['next weekend in the morning keeps the day part', { day_kind: 'next_weekend', day_part: 'morning' }, { kind: 'window', from_day: '2026-12-26', days: 2, from_hour: 8, until_hour: 12 }],
    ['weekdays said on Saturday are next Monday through Friday', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-12-21', days: 5 }],
  ]);

  tableOn('2026-12-13', [
    ['next weekend said on Sunday is next Saturday, not today', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2026-12-19', days: 2 }],
    ['next weekend with an afternoon on Sunday', { day_kind: 'next_weekend', day_part: 'afternoon' }, { kind: 'window', from_day: '2026-12-19', days: 2, from_hour: 12, until_hour: 19 }],
    ['weekdays said on Sunday are next Monday through Friday', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-12-14', days: 5 }],
    ['next weekend with a named Saturday is that Saturday', { day_kind: 'next_weekend', weekday: 'saturday' }, { kind: 'window', from_day: '2026-12-19', days: 1 }],
  ]);

  tableOn('2026-11-28', [
    ['weekdays said on a Saturday cross into the next month', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-11-30', days: 5 }],
    ['next weekend said on a Saturday crosses into December', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2026-12-05', days: 2 }],
  ]);

  tableOn('2026-12-31', [
    ['weekdays said on Thursday cross the year end', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-12-31', days: 2 }],
    ['next weekend said on Thursday lands in January', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2027-01-02', days: 2 }],
  ]);

  tableOn('2026-12-27', [
    ['next weekend said on Sunday lands in January', { day_kind: 'next_weekend' }, { kind: 'window', from_day: '2027-01-02', days: 2 }],
    ['weekdays said on Sunday cross the year end', { day_kind: 'weekdays' }, { kind: 'window', from_day: '2026-12-28', days: 5 }],
  ]);

  tableOn('2026-12-14', [
    ['next week weekend said on Monday is the weekend after next Monday', { day_kind: 'next_week_weekend' }, { kind: 'window', from_day: '2026-12-26', days: 2 }],
    ['next week weekend with a named Sunday is that Sunday', { day_kind: 'next_week_weekend', weekday: 'sunday', hour: 10 }, { kind: 'exact', requested_at: '2026-12-20T10:00' }],
  ]);

  tableOn('2026-12-13', [
    ['next week weekend said on Sunday is the weekend of the week starting tomorrow', { day_kind: 'next_week_weekend' }, { kind: 'window', from_day: '2026-12-19', days: 2 }],
  ]);

  tableOn('2026-12-18', [
    ['next week weekend said on Friday is the weekend after next Monday', { day_kind: 'next_week_weekend' }, { kind: 'window', from_day: '2026-12-26', days: 2 }],
    ['next week weekend in the afternoon keeps the day part', { day_kind: 'next_week_weekend', day_part: 'afternoon' }, { kind: 'window', from_day: '2026-12-26', days: 2, from_hour: 12, until_hour: 19 }],
  ]);

  tableOn('2026-12-19', [
    ['next week weekend said on Saturday skips the coming weekend', { day_kind: 'next_week_weekend' }, { kind: 'window', from_day: '2026-12-26', days: 2 }],
  ]);

  tableOn('2026-12-31', [
    ['next week weekend said on Thursday lands in January', { day_kind: 'next_week_weekend' }, { kind: 'window', from_day: '2027-01-09', days: 2 }],
  ]);

  tableOn('2026-12-27', [
    ['next week weekend said on Sunday crosses the year end', { day_kind: 'next_week_weekend' }, { kind: 'window', from_day: '2027-01-02', days: 2 }],
  ]);
});

describe('hour range ends', () => {
  table([
    ['10 am to 12 ends at noon', { day_kind: 'tomorrow', hour: 10, hour_to: 12, meridiem: 'am' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 10, until_hour: 12 }],
    ['9 to 12 am ends at noon', { day_kind: 'tomorrow', hour: 9, hour_to: 12, meridiem: 'am' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 9, until_hour: 12 }],
    ['9 to 12 with no meridiem ends at noon', { day_kind: 'tomorrow', hour: 9, hour_to: 12 }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 9, until_hour: 12 }],
    ['a pm start to 12 keeps asking which_hour', { day_kind: 'tomorrow', hour: 5, hour_to: 12, meridiem: 'pm' }, { kind: 'unclear', ask: 'which_hour' }],
    ['an afternoon start to 12 keeps asking which_hour', { day_kind: 'tomorrow', hour: 7, hour_to: 12 }, { kind: 'unclear', ask: 'which_hour' }],
    ['10 am to 4 pm, both written in 24-hour form, is 10:00 to 16:00', { day_kind: 'tomorrow', hour: 10, hour_to: 16 }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 10, until_hour: 16 }],
    ['11 am to 2 pm, both written in 24-hour form, is 11:00 to 14:00', { day_kind: 'tomorrow', hour: 11, hour_to: 14 }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 11, until_hour: 14 }],
  ]);
});

describe('intent and past exact', () => {
  table([
    ['none intent', { intent: 'none' }, { kind: 'none' }],
    ['declines offer', { intent: 'declines_offer', day_kind: 'tomorrow', hour: 10 }, { kind: 'none' }],
    ['cancels visit', { intent: 'cancel_visit', day_kind: 'tomorrow', hour: 10 }, { kind: 'none' }],
    ['wants visit without time is open', { intent: 'wants_visit' }, { kind: 'open' }],
    ['asks times without time is open', { intent: 'asks_times' }, { kind: 'open' }],
    ['change visit without time is open', { intent: 'change_visit' }, { kind: 'open' }],
    ['proposes time without time is open', { intent: 'proposes_time' }, { kind: 'open' }],
    ['asks times with day gives a window', { intent: 'asks_times', day_kind: 'tomorrow' }, { kind: 'window', from_day: '2026-12-16', days: 1 }],
    ['today hour 8 is past', { day_kind: 'today', hour: 8 }, { kind: 'unclear', ask: 'which_day' }],
    ['today at now is not ahead', { day_kind: 'today', hour: 9 }, { kind: 'unclear', ask: 'which_day' }],
    ['today hour 10 is ahead', { day_kind: 'today', hour: 10 }, { kind: 'exact', requested_at: '2026-12-15T10:00' }],
  ]);
});

describe('calls, booked mentions and another timezone', () => {
  table([
    ['mode call is a call', { mode: 'call', day_kind: 'tomorrow', hour: 10 }, { kind: 'call' }],
    ['mode call wins over a cancel', { mode: 'call', intent: 'cancel_visit' }, { kind: 'call' }],
    ['mode call wins over a pointed offer', { mode: 'call', intent: 'accepts_offer', offer_index: 1 }, { kind: 'call' }],
    ['mode unknown is not a call', { mode: 'unknown', day_kind: 'tomorrow', hour: 10 }, { kind: 'exact', requested_at: '2026-12-16T10:00' }],
    ['mentioning an agreed visit is a booked mention', { intent: 'mentions_booked', day_kind: 'tomorrow', hour: 10 }, { kind: 'booked_mention' }],
    ['booked mention without any time', { intent: 'mentions_booked' }, { kind: 'booked_mention' }],
    ['another timezone with an hour asks which_timezone', { other_timezone: true, day_kind: 'tomorrow', hour: 10 }, { kind: 'unclear', ask: 'which_timezone' }],
    ['another timezone without a day asks which_timezone', { other_timezone: true, hour: 10 }, { kind: 'unclear', ask: 'which_timezone' }],
    ['another timezone without an hour keeps the day', { other_timezone: true, day_kind: 'tomorrow' }, { kind: 'window', from_day: '2026-12-16', days: 1 }],
    ['another timezone on an accepted offer is not a time question', { other_timezone: true, intent: 'accepts_offer' }, { kind: 'open' }],
  ]);
});

describe('several possible times', () => {
  table([
    ['a stated day becomes a window', { day_kind: 'tomorrow', hour: 10, several_times: true }, { kind: 'window', from_day: '2026-12-16', days: 1 }],
    ['a stated day keeps its day part', { day_kind: 'tomorrow', hour: 10, several_times: true, day_part: 'morning' }, { kind: 'window', from_day: '2026-12-16', days: 1, from_hour: 8, until_hour: 12 }],
    ['a weekday becomes its day window', { day_kind: 'weekday', weekday: 'friday', hour: 10, several_times: true }, { kind: 'window', from_day: '2026-12-18', days: 1 }],
    ['a week range keeps its days', { day_kind: 'this_week', several_times: true }, { kind: 'window', from_day: '2026-12-15', days: 6 }],
    ['a day part bounds a week range', { day_kind: 'next_week', several_times: true, day_part: 'morning' }, { kind: 'window', from_day: '2026-12-21', days: 7, from_hour: 8, until_hour: 12 }],
    ['an hour with no day asks which_time', { hour: 10, several_times: true }, { kind: 'unclear', ask: 'which_time' }],
    ['no time at all asks which_time', { several_times: true }, { kind: 'unclear', ask: 'which_time' }],
  ]);

  tableWithOffers([
    ['the shared offered day gives its window', { hour: 10, several_times: true }, ['dec16_10', 'dec16_15'], { kind: 'window', from_day: '2026-12-16', days: 1 }],
    ['offers on two days ask which_time', { hour: 10, several_times: true }, ['dec16_10', 'dec18_10'], { kind: 'unclear', ask: 'which_time' }],
  ]);
});

describe('hour without a day', () => {
  tableWithOffers([
    ['the shared offered day resolves the hour', { hour: 10 }, ['dec16_10', 'dec16_15'], { kind: 'exact', requested_at: '2026-12-16T10:00' }],
    ['an hour outside the offers still uses their shared day', { hour: 17 }, ['dec16_10', 'dec16_15'], { kind: 'exact', requested_at: '2026-12-16T17:00' }],
    ['an hour with morning day part uses the shared day', { hour: 8, day_part: 'morning' }, ['dec16_10'], { kind: 'exact', requested_at: '2026-12-16T08:00' }],
    ['offers on two days ask which_day', { hour: 10 }, ['dec16_10', 'dec18_10'], { kind: 'unclear', ask: 'which_day' }],
    ['an hour that would be ahead today still asks without offers', { hour: 17 }, [], { kind: 'unclear', ask: 'which_day' }],
    ['an hour in the past asks which_day', { hour: 8 }, [], { kind: 'unclear', ask: 'which_day' }],
  ]);

  it.each(ZONES)('stays unclear with offers but two days (%s)', (zone) => {
    const now = nowAt(zone);
    expect(resolveVisitTime(reading({ hour: 10 }), {
      now, timeZone: zone, offered: offers(zone, ['dec15_08', 'dec16_10']),
    })).toEqual({ kind: 'unclear', ask: 'which_day' });
  });
});

describe('accepts_offer', () => {
  it.each(ZONES)('picks the accepted offer (%s)', (zone) => {
    const now = nowAt(zone);
    const twoDays = offers(zone, ['dec16_10', 'dec18_10']);
    const sameDay = offers(zone, ['dec16_10', 'dec16_15']);

    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 2 }), {
      now, timeZone: zone, offered: twoDays,
    })).toEqual({ kind: 'exact', requested_at: '2026-12-18T10:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 1 }), {
      now, timeZone: zone, offered: twoDays,
    })).toEqual({ kind: 'exact', requested_at: '2026-12-16T10:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', hour: 15 }), {
      now, timeZone: zone, offered: sameDay,
    })).toEqual({ kind: 'exact', requested_at: '2026-12-16T15:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', hour: 5 }), {
      now, timeZone: zone, offered: sameDay,
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', day_kind: 'weekday', weekday: 'friday' }), {
      now, timeZone: zone, offered: twoDays,
    })).toEqual({ kind: 'exact', requested_at: '2026-12-18T10:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', day_kind: 'weekday', weekday: 'saturday' }), {
      now, timeZone: zone, offered: twoDays,
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer' }), {
      now, timeZone: zone, offered: offers(zone, ['dec16_10']),
    })).toEqual({ kind: 'exact', requested_at: '2026-12-16T10:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer' }), {
      now, timeZone: zone, offered: twoDays,
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 3 }), {
      now, timeZone: zone, offered: twoDays,
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer' }), {
      now, timeZone: zone, offered: [],
    })).toEqual({ kind: 'open' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer' }), {
      now, timeZone: zone, offered: offers(zone, ['dec15_08']),
    })).toEqual({ kind: 'unclear', ask: 'which_day' });
  });

  it.each(ZONES)('an hour beats a pointed offer at another hour (%s)', (zone) => {
    const now = nowAt(zone);
    const sameDay = offers(zone, ['dec16_10', 'dec16_15']);

    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 1, hour: 15 }), {
      now, timeZone: zone, offered: sameDay,
    })).toEqual({ kind: 'exact', requested_at: '2026-12-16T15:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 1, hour: 10 }), {
      now, timeZone: zone, offered: sameDay,
    })).toEqual({ kind: 'exact', requested_at: '2026-12-16T10:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 1, hour: 8 }), {
      now, timeZone: zone, offered: sameDay,
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 2, several_times: true }), {
      now, timeZone: zone, offered: sameDay,
    })).toEqual({ kind: 'unclear', ask: 'which_time' });
  });

  it.each(ZONES)('without offers a day or an hour follows the normal rules, a bare yes stays open (%s)', (zone) => {
    const options = { now: nowAt(zone), timeZone: zone, offered: [] };

    expect(resolveVisitTime(reading({ intent: 'accepts_offer', day_kind: 'tomorrow', hour: 10 }), options))
      .toEqual({ kind: 'exact', requested_at: '2026-12-16T10:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', day_kind: 'tomorrow' }), options))
      .toEqual({ kind: 'window', from_day: '2026-12-16', days: 1 });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', hour: 10 }), options))
      .toEqual({ kind: 'unclear', ask: 'which_day' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer' }), options))
      .toEqual({ kind: 'open' });
  });

  it.each(ZONES)('a valid index with time words but no hour stays the pointed offer, with no guessed hour (%s)', (zone) => {
    const options = { now: nowAt(zone), timeZone: zone, offered: offers(zone, ['dec16_10', 'dec16_15']) };

    expect(resolveVisitTime(reading({
      intent: 'accepts_offer',
      offer_index: 2,
      hour: null,
      day_part: 'afternoon',
      time_is_limit: 'from',
    }), options)).toEqual({ kind: 'exact', requested_at: '2026-12-16T15:00' });
  });

  it.each(ZONES)('an offer_index outside the list never books by itself (%s)', (zone) => {
    const options = { now: nowAt(zone), timeZone: zone };

    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 3 }), {
      ...options, offered: offers(zone, ['dec16_10']),
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 3 }), {
      ...options, offered: offers(zone, ['dec16_10', 'dec18_10']),
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer', offer_index: 0 }), {
      ...options, offered: offers(zone, ['dec16_10']),
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
    expect(resolveVisitTime(reading({
      intent: 'accepts_offer', offer_index: 3, day_kind: 'weekday', weekday: 'wednesday', hour: 10,
    }), {
      ...options, offered: offers(zone, ['dec16_10', 'dec18_10']),
    })).toEqual({ kind: 'unclear', ask: 'which_offer' });
  });
});

describe('a decision pick that the written words fit twice', () => {
  it.each(ZONES)('is ambiguous when the lead hour fits two offers, and trusted otherwise (%s)', (zone) => {
    const options = { now: nowAt(zone), timeZone: zone };
    const three = offers(zone, ['dec16_10', 'dec16_15', 'dec18_10']);

    expect(chosenOfferIsAmbiguous(reading({ intent: 'accepts_offer', hour: 10 }), {
      ...options, offered: three,
    })).toBe(true);
    expect(chosenOfferIsAmbiguous(reading({
      intent: 'accepts_offer', day_kind: 'weekday', weekday: 'wednesday',
    }), { ...options, offered: three })).toBe(true);
    expect(chosenOfferIsAmbiguous(reading({
      intent: 'accepts_offer', day_kind: 'weekday', weekday: 'wednesday', hour: 15,
    }), { ...options, offered: three })).toBe(false);
    expect(chosenOfferIsAmbiguous(reading({
      intent: 'accepts_offer', day_kind: 'weekday', weekday: 'friday',
    }), { ...options, offered: three })).toBe(false);
    expect(chosenOfferIsAmbiguous(reading({ intent: 'accepts_offer', hour: 10, offer_index: 1 }), {
      ...options, offered: three,
    })).toBe(false);
    expect(chosenOfferIsAmbiguous(reading({ intent: 'accepts_offer' }), {
      ...options, offered: three,
    })).toBe(false);
  });
});

describe('DST day', () => {
  it('resolves Madrid across the spring-forward day', () => {
    const timeZone = 'Europe/Madrid';
    const now = new Date('2026-03-29T01:30:00.000Z'); // 03:30 CEST
    expect(resolveVisitTime(reading({ day_kind: 'today', hour: 3, meridiem: 'am' }), {
      now, timeZone, offered: [],
    })).toEqual({ kind: 'unclear', ask: 'which_day' });
    expect(resolveVisitTime(reading({ day_kind: 'today', hour: 3, minute: 45, meridiem: 'am' }), {
      now, timeZone, offered: [],
    })).toEqual({ kind: 'exact', requested_at: '2026-03-29T03:45' });
    expect(resolveVisitTime(reading({ day_kind: 'today', hour: 4, meridiem: 'am' }), {
      now, timeZone, offered: [],
    })).toEqual({ kind: 'exact', requested_at: '2026-03-29T04:00' });
    expect(resolveVisitTime(reading({ intent: 'accepts_offer' }), {
      now,
      timeZone,
      offered: [{ starts_at: '2026-03-29T02:15:00.000Z' }], // 04:15 CEST
    })).toEqual({ kind: 'exact', requested_at: '2026-03-29T04:15' });
  });
});

describe('hourBoundsWithoutDay', () => {
  it.each<[string, Partial<VisitReading>, unknown]>([
    ['a range with no day is its hours', { hour: 11, hour_to: 14, meridiem: 'am' }, { from_hour: 11, until_hour: 14 }],
    ['an exact hour is that hour to the next', { hour: 10, meridiem: 'am' }, { from_hour: 10, until_hour: 11 }],
    ['from is a lower limit only', { hour: 10, meridiem: 'am', time_is_limit: 'from' }, { from_hour: 10 }],
    ['until is an upper limit only', { hour: 15, time_is_limit: 'until' }, { until_hour: 15 }],
    ['the day part intersects an exact hour', { hour: 15, day_part: 'afternoon' }, { from_hour: 15, until_hour: 16 }],
    ['the day part intersects a range', { hour: 10, hour_to: 14, meridiem: 'am', day_part: 'morning' }, { from_hour: 10, until_hour: 12 }],
    ['a named day has no hour bounds', { day_kind: 'tomorrow', hour: 10, meridiem: 'am' }, null],
    ['several times has no hour bounds', { hour: 10, meridiem: 'am', several_times: true }, null],
    ['no hour has no bounds', { day_part: 'morning' }, null],
    ['a range that ends before it starts has no bounds', { hour: 14, hour_to: 12, meridiem: 'am', day_part: 'none' }, null],
    ['a range with contradicting ends has no bounds', { hour: 11, hour_to: 2, meridiem: 'am', day_part: 'none' }, null],
    ['an hour outside the day part is empty', { hour: 14, meridiem: 'am', day_part: 'morning' }, null],
  ])('%s', (_name, overrides, expected) => {
    expect(hourBoundsWithoutDay(reading(overrides))).toEqual(expected);
  });
});
