import { describe, expect, it } from 'vitest';
import { nextSendableAt } from '../index.ts';

/** The window a test passes explicitly; a null gate means no gate at all. */
const NIGHT_GATE = { start: '21:00', end: '09:00' };

describe('nextSendableAt', () => {
  it('allows every instant when no gate is set', () => {
    const threeAm = new Date('2026-06-16T09:00:00.000Z');
    expect(nextSendableAt(threeAm, 'America/Mexico_City', null).toISOString())
      .toBe(threeAm.toISOString());
  });

  it('uses the gate timezone over the account timezone', () => {
    const threeAmMadrid = new Date('2026-06-16T01:00:00.000Z');
    expect(nextSendableAt(threeAmMadrid, 'America/Mexico_City', { ...NIGHT_GATE, timezone: 'Europe/Madrid' }).toISOString())
      .toBe('2026-06-16T07:00:00.000Z');
  });

  it('holds a same-day window that does not wrap midnight until its end', () => {
    const gate = { start: '02:00', end: '07:00' };
    const threeAm = new Date('2026-06-16T09:00:00.000Z');
    expect(nextSendableAt(threeAm, 'America/Mexico_City', gate).toISOString())
      .toBe('2026-06-16T13:00:00.000Z');
  });
  it('returns the instant inside local [09:00, 21:00)', () => {
    const tenMexico = new Date('2026-06-15T16:00:00.000Z');
    expect(nextSendableAt(tenMexico, 'America/Mexico_City', NIGHT_GATE).toISOString())
      .toBe(tenMexico.toISOString());

    const tenMadrid = new Date('2026-06-15T08:00:00.000Z');
    expect(nextSendableAt(tenMadrid, 'Europe/Madrid', NIGHT_GATE).toISOString())
      .toBe(tenMadrid.toISOString());
  });

  it('moves 08:59 to 09:00 the same local day', () => {
    const justBefore = new Date('2026-06-15T14:59:00.000Z');
    expect(nextSendableAt(justBefore, 'America/Mexico_City', NIGHT_GATE).toISOString())
      .toBe('2026-06-15T15:00:00.000Z');
  });

  it('moves 21:00 and 23:30 to 09:00 the next local day', () => {
    const atStart = new Date('2026-06-16T03:00:00.000Z');
    expect(nextSendableAt(atStart, 'America/Mexico_City', NIGHT_GATE).toISOString())
      .toBe('2026-06-16T15:00:00.000Z');

    const late = new Date('2026-06-16T05:30:00.000Z');
    expect(nextSendableAt(late, 'America/Mexico_City', NIGHT_GATE).toISOString())
      .toBe('2026-06-16T15:00:00.000Z');
  });

  it('keeps 09:00 Madrid across the spring DST change', () => {
    const before = new Date('2026-03-28T22:30:00.000Z');
    expect(nextSendableAt(before, 'Europe/Madrid', NIGHT_GATE).toISOString())
      .toBe('2026-03-29T07:00:00.000Z');

    const fallBefore = new Date('2026-10-24T21:30:00.000Z');
    expect(nextSendableAt(fallBefore, 'Europe/Madrid', NIGHT_GATE).toISOString())
      .toBe('2026-10-25T08:00:00.000Z');
  });

  it('uses custom quiet hours as the local [end, start) send window', () => {
    const quiet = { start: '20:00', end: '11:00' };
    const inside = new Date('2026-06-15T17:00:00.000Z');
    expect(nextSendableAt(inside, 'America/Mexico_City', quiet).toISOString())
      .toBe(inside.toISOString());

    const beforeEnd = new Date('2026-06-15T16:00:00.000Z');
    expect(nextSendableAt(beforeEnd, 'America/Mexico_City', quiet).toISOString())
      .toBe('2026-06-15T17:00:00.000Z');

    const atStart = new Date('2026-06-16T02:00:00.000Z');
    expect(nextSendableAt(atStart, 'America/Mexico_City', quiet).toISOString())
      .toBe('2026-06-16T17:00:00.000Z');
  });
});
