import { describe, expect, it } from 'vitest';
import { homeNameIn } from './contact.ts';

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
