import { describe, expect, it } from 'vitest';
import {
  formatRange,
  formatSlot,
  mergeRanges,
  zoneLabel,
  pickOffers,
  snapRequest,
  type Slot,
} from './scheduling.ts';

const TZ = 'UTC';
const DAY = '2026-12-15'; // martes

function slot(start: string, minutes = 60): Slot {
  const startsAt = new Date(`${start}Z`);
  return { startsAt, endsAt: new Date(startsAt.getTime() + minutes * 60_000) };
}

function hms(t: Date): string {
  return t.toISOString().slice(11, 16);
}

function localClock(t: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(t);
}

describe('mergeRanges', () => {
  it('unions overlapping slots', () => {
    const ranges = mergeRanges([slot(`${DAY}T11:00`), slot(`${DAY}T11:30`)], TZ);
    expect(ranges).toHaveLength(1);
    expect(hms(ranges[0]!.startsAt)).toBe('11:00');
    expect(hms(ranges[0]!.endsAt)).toBe('12:30');
    expect(ranges[0]!.day).toBe(DAY);
  });

  it('merges touching intervals', () => {
    const ranges = mergeRanges([slot(`${DAY}T11:00`), slot(`${DAY}T12:00`)], TZ);
    expect(ranges).toHaveLength(1);
    expect(hms(ranges[0]!.startsAt)).toBe('11:00');
    expect(hms(ranges[0]!.endsAt)).toBe('13:00');
  });

  it('never crosses local midnight', () => {
    const ranges = mergeRanges([slot(`${DAY}T23:00`, 120)], TZ);
    expect(ranges).toHaveLength(2);
    expect(ranges[0]!).toMatchObject({ day: DAY });
    expect(hms(ranges[0]!.startsAt)).toBe('23:00');
    expect(hms(ranges[0]!.endsAt)).toBe('00:00');
    expect(ranges[1]!).toMatchObject({ day: '2026-12-16' });
    expect(hms(ranges[1]!.startsAt)).toBe('00:00');
    expect(hms(ranges[1]!.endsAt)).toBe('01:00');
  });

  it('uses the local day, not UTC, in a real timezone', () => {
    // Mexico City (UTC-6): 23:30Z–00:30Z is 17:30–18:30 same local day.
    const ranges = mergeRanges(
      [slot('2026-12-15T23:30')],
      'America/Mexico_City',
    );
    expect(ranges).toHaveLength(1);
    expect(ranges[0]!.day).toBe('2026-12-15');
    expect(hms(ranges[0]!.startsAt)).toBe('23:30'); // hms is UTC
    expect(localClock(ranges[0]!.startsAt, 'America/Mexico_City')).toBe('17:30');
    expect(localClock(ranges[0]!.endsAt, 'America/Mexico_City')).toBe('18:30');
  });

  it('splits at true local midnight across a DST spring-forward', () => {
    // New York 2026-03-08: 02:00 → 03:00 local. UTC 04:00–12:00 is
    // local 23:00 Mar 7 (EST) – 07:00 Mar 8 (EDT); midnight is 05:00Z.
    const ranges = mergeRanges([slot('2026-03-08T04:00', 480)], 'America/New_York');
    expect(ranges).toHaveLength(2);
    expect(ranges[0]!).toMatchObject({ day: '2026-03-07' });
    expect(localClock(ranges[0]!.startsAt, 'America/New_York')).toBe('23:00');
    expect(localClock(ranges[0]!.endsAt, 'America/New_York')).toBe('00:00');
    expect(ranges[1]!).toMatchObject({ day: '2026-03-08' });
    expect(localClock(ranges[1]!.startsAt, 'America/New_York')).toBe('00:00');
    expect(localClock(ranges[1]!.endsAt, 'America/New_York')).toBe('08:00');
  });

  it('sorts output and handles empty input', () => {
    const ranges = mergeRanges(
      [slot(`${DAY}T14:00`), slot(`${DAY}T09:00`)],
      TZ,
    );
    expect(ranges.map((r) => hms(r.startsAt))).toEqual(['09:00', '14:00']);
    expect(mergeRanges([], TZ)).toEqual([]);
  });
});

describe('formatRange / formatSlot', () => {
  const range = { startsAt: new Date(`${DAY}T11:00Z`), endsAt: new Date(`${DAY}T14:00Z`) };

  it('formats a range in es-MX, 24h', () => {
    expect(formatRange(range, 'es-MX', TZ)).toBe('martes 15 de diciembre, de 11:00 a 14:00');
  });

  it('formats a range in es-ES', () => {
    expect(formatRange(range, 'es-ES', TZ)).toBe('martes 15 de diciembre, de 11:00 a 14:00');
  });

  it('formats a range in en-US, 24h', () => {
    expect(formatRange(range, 'en-US', TZ)).toBe('Tuesday, December 15, 11:00 to 14:00');
  });

  it('formats a slot', () => {
    expect(formatSlot(slot(`${DAY}T11:00`), 'es-MX', TZ)).toBe('martes 15 de diciembre, 11:00');
  });

  it('formats a slot in en-US', () => {
    expect(formatSlot(slot(`${DAY}T11:00`), 'en-US', TZ)).toBe('Tuesday, December 15, 11:00');
  });

  it('names a zone as a place in Spanish and English, five zones and the GMT fallback', () => {
    const may = new Date('2033-05-10T16:00:00.000Z');
    const winter = new Date('2033-01-10T16:00:00.000Z');
    expect(zoneLabel(may, 'America/Mexico_City', 'es')).toBe('hora de Ciudad de México');
    expect(zoneLabel(may, 'America/Mexico_City', 'en')).toBe('Mexico City time');
    expect(zoneLabel(winter, 'Europe/Madrid', 'es')).toBe('hora de España');
    expect(zoneLabel(winter, 'Europe/Madrid', 'en')).toBe('Spain time');
    expect(zoneLabel(may, 'America/Cancun', 'es')).toBe('hora de Cancún');
    expect(zoneLabel(may, 'America/Cancun', 'en')).toBe('Cancún time');
    expect(zoneLabel(may, 'Asia/Kolkata', 'es')).toBe('hora de India');
    expect(zoneLabel(may, 'Asia/Kolkata', 'en')).toBe('India time');
    expect(zoneLabel(may, 'America/Argentina/Buenos_Aires', 'es')).toBe('hora de Buenos Aires');
    expect(zoneLabel(may, 'America/Argentina/Buenos_Aires', 'en')).toBe('Buenos Aires time');
    expect(zoneLabel(may, 'UTC', 'es')).toBe('GMT+0');
    expect(zoneLabel(may, 'UTC', 'en')).toBe('GMT+0');
  });

  it('uses the timezone for both date words and clock', () => {
    // 23:00Z is 17:00 in Mexico City on the same local day.
    expect(formatSlot(slot(`${DAY}T23:00`), 'es-MX', 'America/Mexico_City')).toBe(
      'martes 15 de diciembre, 17:00',
    );
  });
});

describe('pickOffers', () => {
  it('one → first slot only', () => {
    const offers = pickOffers(
      [slot(`${DAY}T11:00`), slot(`${DAY}T12:00`)],
      'one',
      TZ,
    );
    expect(offers).toHaveLength(1);
    expect(hms((offers[0]! as Slot).startsAt)).toBe('11:00');
  });

  it('three → first 3, deduplicated by start time', () => {
    const offers = pickOffers(
      [
        slot(`${DAY}T11:00`),
        slot(`${DAY}T11:00`),
        slot(`${DAY}T12:00`),
        slot(`${DAY}T14:00`),
        slot(`${DAY}T15:00`),
      ],
      'three',
      TZ,
    );
    expect(offers.map((o) => hms((o as Slot).startsAt))).toEqual(['11:00', '12:00', '14:00']);
  });

  it('five → first 5 merged ranges', () => {
    // Half-hour slots on the hour → 30-min gap between ranges.
    const slots: Slot[] = [];
    for (let k = 0; k < 7; k++) {
      slots.push(slot(`${DAY}T${String(9 + k).padStart(2, '0')}:00`, 30));
    }
    const offers = pickOffers(slots, 'five', TZ);
    expect(offers).toHaveLength(5);
    expect(hms(offers[0]!.startsAt)).toBe('09:00');
    expect(hms(offers[0]!.endsAt)).toBe('09:30');
  });

  it('full_day → all merged ranges of the earliest day, ceiling 24', () => {
    const slots: Slot[] = [];
    for (let k = 0; k < 25; k++) {
      const min = k * 55;
      const start = new Date(Date.parse(`${DAY}T00:00:00Z`) + min * 60_000);
      slots.push({ startsAt: start, endsAt: new Date(start.getTime() + 30 * 60_000) });
    }
    slots.push(slot('2026-12-16T11:00'));
    const offers = pickOffers(slots, 'full_day', TZ);
    expect(offers).toHaveLength(24);
    expect(offers.every((o) => (o as { day: string }).day === DAY)).toBe(true);
  });

  it('day option restricts to that local day', () => {
    const offers = pickOffers(
      [slot(`${DAY}T11:00`), slot('2026-12-16T11:00')],
      'three',
      TZ,
      { day: '2026-12-16' },
    );
    expect(offers).toHaveLength(1);
    expect(hms((offers[0]! as Slot).startsAt)).toBe('11:00');
  });
});

describe('snapRequest', () => {
  it('snaps to the requested time when free', () => {
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T11:00`, 120)])).toEqual({
        startsAt: new Date(`${DAY}T11:00Z`),
      });
  });

  it('probes +15 before -15 (tie goes later)', () => {
    // +15: free starts at 11:15, so -15 is impossible and 0 fails.
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T11:15`, 105)])).toEqual({
        startsAt: new Date(`${DAY}T11:15Z`),
      });
    // -15 wins when 0 and +15 fail: free ends 11:50 so [11:00,12:00] and
    // [11:15,12:15] never fit, but [10:45,11:45] does.
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T10:45`, 65)])).toEqual({
        startsAt: new Date(`${DAY}T10:45Z`),
      });
  });

  it('probes +30, +45 in order', () => {
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T11:30`)])).toEqual({
        startsAt: new Date(`${DAY}T11:30Z`),
      });
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T11:45`)])).toEqual({
        startsAt: new Date(`${DAY}T11:45Z`),
      });
  });

  it('+60 is the last probe', () => {
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T12:00`)])).toEqual({
        startsAt: new Date(`${DAY}T12:00Z`),
      });
  });

  it('never probes -30', () => {
    // Only -30 would fit [10:30,11:30]; -15 fails (ends 11:30 < 11:45).
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T10:30`)])).toBeNull();
  });

  it('window must sit inside one merged free range (touching slots union)', () => {
    const slots = [slot(`${DAY}T11:00`), slot(`${DAY}T12:00`)];
    expect(snapRequest(new Date(`${DAY}T11:30Z`), slots)).toEqual({
        startsAt: new Date(`${DAY}T11:30Z`),
      });
  });

  it('honors a custom visit length', () => {
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T11:00`, 30)], 30)).toEqual({
        startsAt: new Date(`${DAY}T11:00Z`),
      });
  });

  it('returns null when nothing fits', () => {
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [])).toBeNull();
    expect(snapRequest(new Date(`${DAY}T11:00Z`), [slot(`${DAY}T15:00`)])).toBeNull();
  });
});
