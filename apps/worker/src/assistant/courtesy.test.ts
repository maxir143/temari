import { describe, expect, it } from 'vitest';
import { onlyCourtesy } from './courtesy.ts';

const QUESTION = '¿Te interesa agendar una visita?';
const STATEMENT = 'Tenemos opciones en Polanco.';

describe('onlyCourtesy', () => {
  it.each([
    ['Gracias'],
    ['muchas gracias'],
    ['Mil gracias!!'],
    ['Muchísimas gracias 🙏'],
    ['muy amable'],
    ['Saludos'],
    ['Hasta luego.'],
    ['Adiós'],
    ['Igualmente, buen día'],
    ['Buenas tardes, gracias'],
    ['buenas noches, gracias'],
    ['Quedo pendiente'],
    ['estamos pendientes, gracias'],
    ['Thanks!'],
    ['thank you so much'],
    ['Thank you very much, bye'],
    ['have a nice day'],
    ['Regards'],
  ])('is true for a plain thank-you or goodbye: %s', (body) => {
    expect(onlyCourtesy([body], STATEMENT)).toBe(true);
  });

  it('is true when acceptance words sit beside thanks and no question was asked', () => {
    expect(onlyCourtesy(['Ok, gracias'], STATEMENT)).toBe(true);
    expect(onlyCourtesy(['Sí, gracias'], STATEMENT)).toBe(true);
    expect(onlyCourtesy(['Great, thanks'], STATEMENT)).toBe(true);
  });

  it('is true across several inbounds that are each a thanks or goodbye', () => {
    expect(onlyCourtesy(['Gracias', 'Hasta luego'], QUESTION)).toBe(true);
  });

  it('is false after a question when acceptance words are used', () => {
    expect(onlyCourtesy(['Ok, gracias'], QUESTION)).toBe(false);
    expect(onlyCourtesy(['Sí, gracias'], QUESTION)).toBe(false);
  });

  it.each([
    ['No, gracias'],
    ['Gracias, ¿cuánto cuesta?'],
    ['Gracias, quiero una visita'],
    ['Gracias Ana'],
    ['Gracias, son 2 recámaras'],
    ['Gracias https://example.com'],
    ['Gracias [imagen]'],
    ['Hola'],
    ['Buenos días'],
    ['Buenas tardes'],
    ['Buen día'],
    ['Ok'],
    ['Vale'],
    ['🙏'],
    ['Gracias y ¿me mandas la ficha?'],
  ])('is false for a non-courtesy message: %s', (body) => {
    expect(onlyCourtesy([body], STATEMENT)).toBe(false);
  });

  it.each([
    ['Gracias'],
    ['Thanks!'],
    ['Ok, gracias'],
  ])('is false for a first message with no outbound yet: %s', (body) => {
    expect(onlyCourtesy([body], null)).toBe(false);
  });

  it('is false for an empty list of inbounds', () => {
    expect(onlyCourtesy([], STATEMENT)).toBe(false);
  });

  it('is false when any inbound since the last outbound is not courtesy', () => {
    expect(onlyCourtesy(['Gracias', 'Tienen algo en Roma?'], STATEMENT)).toBe(false);
  });
});
