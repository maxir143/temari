import { describe, expect, it } from 'vitest';
import { dropRepeatedQuestion, topicsAskedTwice, type AskedMessage } from './asked-topics.ts';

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

describe('dropRepeatedQuestion', () => {
  it('removes a budget question the lead already answered and ends the text with a period', () => {
    expect(dropRepeatedQuestion(
      'Perfecto, tengo opciones en Roma. ¿Cuál es tu presupuesto?',
      [out('¿Cuál es tu presupuesto?'), inn('hasta 3 millones')],
    )).toBe('Perfecto, tengo opciones en Roma.');
  });

  it('keeps the question when three other outbound messages came after it', () => {
    const reply = 'Perfecto, tengo opciones en Roma. ¿Cuál es tu presupuesto?';
    expect(dropRepeatedQuestion(reply, [
      out('¿Cuál es tu presupuesto?'),
      inn('hasta 3 millones'),
      out('Gracias.'),
      out('Te comparto dos fichas.'),
      out('Quedo atento.'),
      inn('ok'),
    ])).toBe(reply);
  });

  it('keeps a reply that is only a greeting and the question', () => {
    const reply = 'Hola, ¿cuál es tu presupuesto?';
    expect(dropRepeatedQuestion(reply, [out('¿Cuál es tu presupuesto?'), inn('hola')])).toBe(reply);
  });

  it('keeps a reworded question with few shared words', () => {
    const reply = 'Perfecto, tengo opciones en Roma. ¿Hasta cuánto puedes pagar, en tu presupuesto mensual?';
    expect(dropRepeatedQuestion(reply, [out('¿Cuál es tu presupuesto?'), inn('hasta 3 millones')])).toBe(reply);
  });

  it('keeps a repeated question about the visit hour', () => {
    const reply = 'Perfecto, te espero. ¿Te viene bien a las 12:30 para ver el departamento?';
    expect(dropRepeatedQuestion(reply, [
      out('¿Te viene bien a las 12:30 para ver el departamento?'),
      inn('sí'),
    ])).toBe(reply);
  });

  it('keeps a repeated question about a day or a visit', () => {
    const reply = 'Perfecto, tengo opciones. ¿El martes te funciona para revisar tu presupuesto?';
    expect(dropRepeatedQuestion(reply, [
      out('¿El martes te funciona para revisar tu presupuesto?'),
      inn('no puedo'),
    ])).toBe(reply);
  });

  it('keeps a question that follows a comma, because it is part of the sentence', () => {
    const reply = 'Para seguir buscando en esas opciones, ¿cuál es tu presupuesto?';
    expect(dropRepeatedQuestion(reply, [out('¿Cuál es tu presupuesto?'), inn('hasta 3 millones')])).toBe(reply);
  });

  it('keeps a repeated place question after a dead end', () => {
    const reply = 'No encontré nada con ese nombre. ¿En qué zona buscas?';
    expect(dropRepeatedQuestion(reply, [out('¿En qué zona buscas?'), inn('no sé')])).toBe(reply);
  });

  it('keeps a question in the middle of the reply', () => {
    const reply = '¿Cuál es tu presupuesto? Te comento después de las opciones de Roma.';
    expect(dropRepeatedQuestion(reply, [out('¿Cuál es tu presupuesto?'), inn('hasta 3 millones')])).toBe(reply);
  });
});
