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

describe('English questions', () => {
  it('counts a place question in English without ¿ as asked twice', () => {
    expect(topicsAskedTwice([
      out('What city are you looking in?'),
      inn('the south'),
      out('Great. Which area do you prefer?'),
      inn('not sure'),
    ])).toEqual(['lugar']);
  });

  it('does not return an English budget question asked only once', () => {
    expect(topicsAskedTwice([
      out('What is your budget?'),
      inn('3 million'),
      out('Thanks. When do you need it?'),
      inn('soon'),
    ])).toEqual([]);
  });

  it('counts a Spanish question written without ¿', () => {
    expect(topicsAskedTwice([
      out('Cual es tu presupuesto?'),
      inn('2 millones'),
      out('Me das tu presupuesto aproximado?'),
      inn('no lo tengo claro'),
    ])).toEqual(['presupuesto']);
  });

  it('reads only the question after the last full stop', () => {
    expect(topicsAskedTwice([
      out('The area has parks. Anything else?'),
      inn('no'),
      out('Good parks there. Anything else you want?'),
      inn('no'),
    ])).toEqual([]);
  });

  it('ignores English questions that contain a clock time', () => {
    expect(topicsAskedTwice([
      out('Is 12:30 ok to review the budget?'),
      inn('yes'),
      out('Is 12:30 ok to review the budget?'),
      inn('no'),
    ])).toEqual([]);
  });

  it('needs buying and renting words together for the operation topic in English', () => {
    expect(topicsAskedTwice([
      out('Are you looking to buy or rent?'),
      inn('buy'),
      out('Do you want to buy something?'),
      inn('yes'),
    ])).toEqual([]);
    expect(topicsAskedTwice([
      out('Is it a purchase or a lease?'),
      inn('lease'),
      out('Purchase or lease, which one?'),
      inn('lease'),
    ])).toEqual(['operacion']);
  });

  it('counts a move or buy timing question in English, but not a visit question', () => {
    expect(topicsAskedTwice([
      out('When do you plan to move?'),
      inn('in May'),
      out('So when do you want to buy?'),
      inn('next year'),
    ])).toEqual(['plazo']);
    expect(topicsAskedTwice([
      out('When can we visit?'),
      inn('Friday'),
      out('When is good for a visit?'),
      inn('Monday'),
    ])).toEqual([]);
  });
});

describe('dropRepeatedQuestion without ¿ and in English', () => {
  it('removes an English budget question the lead already answered', () => {
    expect(dropRepeatedQuestion(
      'Perfecto, tengo opciones en Roma. What is your budget?',
      [out('What is your budget?'), inn('up to 3 million')],
    )).toBe('Perfecto, tengo opciones en Roma.');
  });

  it('removes an English buy or rent question the lead already answered', () => {
    expect(dropRepeatedQuestion(
      'Perfecto, tenemos casas en Roma. Do you want to buy or rent?',
      [out('Do you want to buy or rent?'), inn('buy')],
    )).toBe('Perfecto, tenemos casas en Roma.');
  });

  it('keeps the English question after three other outbound messages', () => {
    const reply = 'Perfecto, tengo opciones en Roma. What is your budget?';
    expect(dropRepeatedQuestion(reply, [
      out('What is your budget?'),
      inn('up to 3 million'),
      out('Thanks.'),
      out('I am sending two listings.'),
      out('I am here.'),
      inn('ok'),
    ])).toBe(reply);
  });

  it('keeps a greeting and the English question', () => {
    const reply = 'Hello, what is your budget?';
    expect(dropRepeatedQuestion(reply, [out('What is your budget?'), inn('hello')])).toBe(reply);
  });

  it('keeps a reworded English question with few shared words', () => {
    const reply = 'Perfecto, tengo opciones en Roma. How much can you pay within your monthly budget?';
    expect(dropRepeatedQuestion(reply, [out('What is your budget?'), inn('up to 3 million')])).toBe(reply);
  });

  it('keeps an English place question after a dead end', () => {
    const reply = 'No encontré nada con ese nombre. What area are you looking in?';
    expect(dropRepeatedQuestion(reply, [out('What area are you looking in?'), inn('not sure')])).toBe(reply);
  });

  it('keeps an English visit hour question', () => {
    const reply = 'Perfecto, te espero. Does 12:30 work for the visit?';
    expect(dropRepeatedQuestion(reply, [out('Does 12:30 work for the visit?'), inn('yes')])).toBe(reply);
  });

  it('keeps an English question in the middle of the reply', () => {
    const reply = 'What is your budget? I will tell you about the Roma options.';
    expect(dropRepeatedQuestion(reply, [out('What is your budget?'), inn('up to 3 million')])).toBe(reply);
  });

  it('keeps an English question that follows a comma, because it is part of the sentence', () => {
    const reply = 'For the next options, what is your budget?';
    expect(dropRepeatedQuestion(reply, [out('What is your budget?'), inn('up to 3 million')])).toBe(reply);
  });

  it('removes a Spanish question written without ¿', () => {
    expect(dropRepeatedQuestion(
      'Perfecto, tengo opciones en Roma. Cual es tu presupuesto?',
      [out('Cual es tu presupuesto?'), inn('hasta 3 millones')],
    )).toBe('Perfecto, tengo opciones en Roma.');
  });

  it('removes a question with a price that has a dot or a comma inside it', () => {
    expect(dropRepeatedQuestion(
      'Perfecto, tengo opciones en Roma. What is your budget of 3,5 million?',
      [out('What is your budget of 3,5 million?'), inn('no')],
    )).toBe('Perfecto, tengo opciones en Roma.');
    expect(dropRepeatedQuestion(
      'Perfecto, tengo opciones en Roma. Cual es tu presupuesto de 3.5 millones?',
      [out('Cual es tu presupuesto de 3.5 millones?'), inn('no')],
    )).toBe('Perfecto, tengo opciones en Roma.');
  });

  it('drops the whole question when its abbreviation dot such as a.m. is not a boundary', () => {
    expect(dropRepeatedQuestion(
      'Perfecto, tengo opciones en Roma. Is 10 a.m. ok to review the budget?',
      [out('Is 10 a.m. ok to review the budget?'), inn('yes')],
    )).toBe('Perfecto, tengo opciones en Roma.');
  });

  it('reads an earlier English question when the reply repeats it with ¿', () => {
    expect(dropRepeatedQuestion(
      'Perfecto, tengo opciones en Roma. ¿What is your budget?',
      [out('What is your budget?'), inn('up to 3 million')],
    )).toBe('Perfecto, tengo opciones en Roma.');
  });

  it('keeps a repeated English question that names a visit day', () => {
    const reply = 'Perfecto, tengo opciones. Does Friday work to review your budget?';
    expect(dropRepeatedQuestion(reply, [
      out('Does Friday work to review your budget?'),
      inn('no puedo'),
    ])).toBe(reply);
  });
});
