import { describe, expect, it } from 'vitest';
import { bookedConfirmation, cancelledConfirmation, rescheduledConfirmation } from './visits.ts';

// 10:00 in Mexico City, 18:00 in Madrid, on the same May day.
const SLOT = { startsAt: new Date('2033-05-10T16:00:00.000Z'), endsAt: new Date('2033-05-10T17:00:00.000Z') };
const MEXICO = 'America/Mexico_City';

describe('visit and online meeting confirmations', () => {
  it('words a visit in Spanish exactly as before', () => {
    expect(bookedConfirmation(SLOT, 'Casa Lirio', 'es-MX', MEXICO, 'es'))
      .toMatch(/^Visita agendada: .*10:00, Casa Lirio\.$/);
    expect(rescheduledConfirmation(SLOT, 'es-MX', MEXICO, 'es')).toMatch(/^Visita reagendada: .*10:00\.$/);
    expect(cancelledConfirmation(SLOT, 'es-MX', MEXICO, 'es')).toMatch(/^Visita cancelada: .*10:00\.$/);
  });

  it('words a visit in English exactly as before', () => {
    expect(bookedConfirmation(SLOT, null, 'es-MX', MEXICO, 'en')).toMatch(/^Visit booked: .*10:00\.$/);
    expect(rescheduledConfirmation(SLOT, 'es-MX', MEXICO, 'en')).toMatch(/^Visit rescheduled: .*10:00\.$/);
    expect(cancelledConfirmation(SLOT, 'es-MX', MEXICO, 'en')).toMatch(/^Visit cancelled: .*10:00\.$/);
  });

  it('says a booked online meeting has its link sent later, in Spanish and English', () => {
    expect(bookedConfirmation(SLOT, null, 'es-MX', MEXICO, 'es', true))
      .toMatch(/^Reunión en línea agendada: .*10:00\. Te enviaremos el enlace por aquí\.$/);
    expect(bookedConfirmation(SLOT, null, 'es-MX', MEXICO, 'en', true))
      .toMatch(/^Online meeting booked: .*10:00\. We will send you the link here\.$/);
  });

  it('words a moved or cancelled online meeting without a link line', () => {
    expect(rescheduledConfirmation(SLOT, 'es-MX', MEXICO, 'es', true)).toMatch(/^Reunión en línea reagendada: .*10:00\.$/);
    expect(cancelledConfirmation(SLOT, 'es-MX', MEXICO, 'en', true)).toMatch(/^Online meeting cancelled: .*10:00\.$/);
  });

  it('reads the hour in the calendar timezone it is given', () => {
    expect(bookedConfirmation(SLOT, null, 'es-MX', 'Europe/Madrid', 'es')).toMatch(/18:00\./);
    expect(bookedConfirmation(SLOT, null, 'es-MX', MEXICO, 'es')).toMatch(/10:00\./);
  });

  it('names the zone after the hour only when it is tagged, in Spanish and English', () => {
    expect(bookedConfirmation(SLOT, null, 'es-MX', MEXICO, 'es', false, true))
      .toMatch(/^Visita agendada: .*10:00 \(hora de Ciudad de México\)\.$/);
    expect(rescheduledConfirmation(SLOT, 'es-MX', 'Europe/Madrid', 'en', false, true))
      .toMatch(/^Visit rescheduled: .*18:00 \(Spain time\)\.$/);
    expect(cancelledConfirmation(SLOT, 'es-MX', MEXICO, 'es', true, true))
      .toMatch(/^Reunión en línea cancelada: .*10:00 \(hora de Ciudad de México\)\.$/);
    expect(bookedConfirmation(SLOT, null, 'es-MX', MEXICO, 'en')).not.toContain('(');
  });
});
