import { describe, expect, it } from 'vitest';
import { topicsAskedTwice, type AskedMessage } from './asked-topics.ts';

const out = (body: string): AskedMessage => ({ direction: 'outbound', body });
const inn = (body: string): AskedMessage => ({ direction: 'inbound', body });

describe('topicsAskedTwice', () => {
  it('returns a topic asked in two of the newest outbound messages, each answered', () => {
    expect(topicsAskedTwice([
      out('¿En qué zona buscas?'),
      inn('en el sur'),
      out('Perfecto. ¿Qué zona te interesa exactamente?'),
      inn('no sé'),
    ])).toEqual(['lugar']);
  });

  it('does not return a topic asked only once', () => {
    expect(topicsAskedTwice([
      out('¿Cuál es tu presupuesto?'),
      inn('hasta 3 millones'),
      out('Gracias. ¿Para cuándo lo necesitas?'),
      inn('pronto'),
    ])).toEqual([]);
  });

  it('ignores questions that contain a clock time or the word horario', () => {
    expect(topicsAskedTwice([
      out('¿Te viene bien a las 12:30?'),
      inn('sí'),
      out('¿Qué horario te conviene?'),
      inn('mañana'),
      out('¿Te viene bien a las 12:30 o a otra hora?'),
      inn('no'),
    ])).toEqual([]);
  });

  it('counts a repeated question without a lead answer in between only once', () => {
    expect(topicsAskedTwice([
      out('¿Cuál es tu presupuesto?'),
      out('¿Cuál es tu presupuesto?'),
      inn('ok'),
    ])).toEqual([]);
  });

  it('matches accented and unaccented spellings', () => {
    expect(topicsAskedTwice([
      out('¿Cuál es tu presupuesto?'),
      inn('2 millones'),
      out('¿Me das tu presupuesto aproximado?'),
      inn('no lo tengo claro'),
    ])).toEqual(['presupuesto']);
    expect(topicsAskedTwice([
      out('¿En qué alcaldía, ubicación o colonia buscas?'),
      inn('Coyoacán'),
      out('¿Qué colonia prefieres?'),
      inn('la del centro'),
    ])).toEqual(['lugar']);
  });

  it('reads only the text between ¿ and ?', () => {
    expect(topicsAskedTwice([
      out('Tenemos zonas bonitas. ¿Te interesa algo?'),
      inn('sí'),
      out('Hay buena zona. ¿Algo más?'),
      inn('no'),
    ])).toEqual([]);
  });

  it('needs buying and renting words together for the operation topic', () => {
    expect(topicsAskedTwice([
      out('¿Buscas comprar o rentar?'),
      inn('comprar'),
      out('¿Quieres comprar algo?'),
      inn('sí'),
    ])).toEqual([]);
    expect(topicsAskedTwice([
      out('¿Buscas comprar o rentar?'),
      inn('comprar'),
      out('¿Es compra o renta?'),
      inn('renta'),
    ])).toEqual(['operacion']);
  });
});
