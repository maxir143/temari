import { describe, expect, it } from 'vitest';
import { nextSendableAt } from '../index.ts';

describe('nextSendableAt', () => {
  it('returns the instant inside local [09:00, 21:00)', () => {
    const tenMexico = new Date('2026-06-15T16:00:00.000Z');
    expect(nextSendableAt(tenMexico, 'America/Mexico_City').toISOString())
      .toBe(tenMexico.toISOString());

    const tenMadrid = new Date('2026-06-15T08:00:00.000Z');
    expect(nextSendableAt(tenMadrid, 'Europe/Madrid').toISOString())
      .toBe(tenMadrid.toISOString());
  });

  it('moves 08:59 to 09:00 the same local day', () => {
    const justBefore = new Date('2026-06-15T14:59:00.000Z');
    expect(nextSendableAt(justBefore, 'America/Mexico_City').toISOString())
      .toBe('2026-06-15T15:00:00.000Z');
  });

  it('moves 21:00 and 23:30 to 09:00 the next local day', () => {
    const atStart = new Date('2026-06-16T03:00:00.000Z');
    expect(nextSendableAt(atStart, 'America/Mexico_City').toISOString())
      .toBe('2026-06-16T15:00:00.000Z');

    const late = new Date('2026-06-16T05:30:00.000Z');
    expect(nextSendableAt(late, 'America/Mexico_City').toISOString())
      .toBe('2026-06-16T15:00:00.000Z');
  });

  it('keeps 09:00 Madrid across the spring DST change', () => {
    const before = new Date('2026-03-28T22:30:00.000Z');
    expect(nextSendableAt(before, 'Europe/Madrid').toISOString())
      .toBe('2026-03-29T07:00:00.000Z');

    const fallBefore = new Date('2026-10-24T21:30:00.000Z');
    expect(nextSendableAt(fallBefore, 'Europe/Madrid').toISOString())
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
