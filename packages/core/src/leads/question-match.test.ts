import { describe, expect, it } from 'vitest';
import { sameQuestion } from './question-match.ts';

const EARLIER_ES = 'La ficha de Del Valle indica el precio, pero no especifica el tamaño del balcón';
const EARLIER_EN = 'The listing shows the price but does not specify the balcony size';

describe('sameQuestion', () => {
  it('treats a contained next question as the same, in Spanish', () => {
    expect(sameQuestion(EARLIER_ES, 'no especifica el tamaño del balcón')).toBe(true);
  });

  it('treats a contained next question as the same, in English', () => {
    expect(sameQuestion(EARLIER_EN, 'does not specify the balcony size')).toBe(true);
  });

  it('treats the same words in other case and accents as the same', () => {
    expect(sameQuestion('Fecha de entrega del departamento', 'FECHA de entrégà del Departamento'))
      .toBe(true);
  });

  it('keeps a next question with an extra fact as new, in Spanish', () => {
    expect(sameQuestion(
      'no especifica el tamaño del balcón',
      'no especifica el tamaño del balcón ni si admite mascotas',
    )).toBe(false);
  });

  it('keeps a next question with an extra fact as new, in English', () => {
    expect(sameQuestion(
      'The listing does not specify the balcony size',
      'The listing does not specify the balcony size or pet policy',
    )).toBe(false);
  });

  it('keeps a next question naming a different home as new, in Spanish and English', () => {
    expect(sameQuestion('Departamento Roma Norte: fecha de entrega', 'Departamento Del Valle: fecha de entrega'))
      .toBe(false);
    expect(sameQuestion('Roma Norte apartment: move-in date', 'Del Valle apartment: move-in date'))
      .toBe(false);
  });

  it('keeps the reverse direction as new: a short earlier question does not cover a longer next one', () => {
    expect(sameQuestion('no especifica el tamaño del balcón', EARLIER_ES)).toBe(false);
    expect(sameQuestion('does not specify the balcony size', EARLIER_EN)).toBe(false);
  });

  it('compares the folded text when the next question has no content words left', () => {
    expect(sameQuestion('¿Y si?', 'y si')).toBe(true);
    expect(sameQuestion('Mascotas: no consta en la ficha', 'no consta')).toBe(false);
    expect(sameQuestion('a b', 'c d')).toBe(false);
  });

  it('refuses a next question with content words against an earlier one with none', () => {
    expect(sameQuestion('tengo información', 'fecha entrega')).toBe(false);
  });
});
