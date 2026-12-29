import { describe, expect, it } from 'vitest';
import { contactCorrectionFor, homeNameIn } from './contact.ts';

describe('homeNameIn', () => {
  it.each([
    ['Calle Uno 117, 4º Derecha', 'Calle Uno 117, 4.º Derecha'],
    ['Edificio Sur 3ºB', 'Edificio Sur 3.º B'],
    ['Edificio Sur 3ºB', 'Edificio Sur 3.ºB'],
    ['Piso 3º2', 'Piso 3.º 2.ª'],
    ['Casa Piso (D)', 'Casa Piso, D'],
    ['Torre 1 - 5', 'Torre 1 5'],
  ])('the home "%s" is named by "%s"', (name, text) => {
    expect(homeNameIn(name, text)).toBe(true);
  });

  it('matches Spanish and English text around the name, ignoring accents and case', () => {
    expect(homeNameIn('Calle Uno 117, 4º Derecha', 'Me interesa la CALLE UNO 117, 4.º derecha, gracias')).toBe(true);
    expect(homeNameIn('Sunset Loft 2º B', 'Could we visit Sunset Loft 2.º B on Friday?')).toBe(true);
    expect(homeNameIn('Casa Mirador', 'Me gusta la Casa Mirador.')).toBe(true);
  });

  it('an amount does not name a home with the same digits', () => {
    expect(homeNameIn('Casa Azul 412', 'Su presupuesto es 10.412 pesos')).toBe(false);
    expect(homeNameIn('Casa Azul 412', 'The budget is $2,412')).toBe(false);
  });

  it('a shorter number does not name a longer one', () => {
    expect(homeNameIn('Calle Uno 11', 'Calle Uno 117, 4º Derecha')).toBe(false);
  });

  it('an empty name names no home', () => {
    expect(homeNameIn('', 'cualquier texto')).toBe(false);
  });
});

describe('contactCorrectionFor', () => {
  it('corrects the stored name the replaced text held and the replacement does not', () => {
    expect(contactCorrectionFor(
      { name: 'Ana Lopes', emails: [] },
      ['Me llamo Ana Lopes'],
      'Me llamo Ana Lopez',
    )).toEqual({ name: 'Ana Lopes' });
  });

  it('keeps a stored name the replacement still holds, as whole words', () => {
    expect(contactCorrectionFor(
      { name: 'Ana', emails: [] },
      ['Soy Ana'],
      'Soy Ana Lopez',
    )).toEqual({});
    expect(contactCorrectionFor(
      { name: 'Ana', emails: [] },
      ['Soy Anabel'],
      'Soy Anabel Lopez',
    )).toEqual({});
  });

  it('corrects only the stored email the replaced text held', () => {
    expect(contactCorrectionFor(
      { name: null, emails: ['otra@example.com', 'ana@example.com'] },
      ['Mi correo es ana@example.com'],
      'Mi correo es ana@example.mx',
    )).toEqual({ email: 'ana@example.com' });
  });

  it('returns nothing when the replaced text held no stored value', () => {
    expect(contactCorrectionFor(
      { name: 'Ana Lopes', emails: ['ana@example.com'] },
      ['Hola, quiero una casa'],
      'Hola, quiero dos casas',
    )).toEqual({});
  });
});

describe('contactCorrectionFor over every older text (ITER-29b)', () => {
  it('corrects a name an older text of the message stored', () => {
    expect(contactCorrectionFor(
      { name: 'Ana Lopes', emails: [] },
      ['Soy Ana Lopes', 'Soy Ana Lopez'],
      'Soy Ana Lopez',
    )).toEqual({ name: 'Ana Lopes' });
  });
});
