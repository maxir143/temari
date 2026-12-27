import { describe, expect, it } from 'vitest';
import { dropRepeatedNotFound, dropRepeatedQuestion, topicsAskedTwice, type AskedMessage } from './asked-topics.ts';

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

describe('dropRepeatedNotFound', () => {
  it('removes a not-found sentence the lead already moved past and capitalizes the next sentence', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. No encontré Roma Norte en el sistema. Te muestro otras opciones en Polanco.',
      [out('No encontré Roma Norte.'), inn('gracias')],
    )).toBe('Entiendo. Te muestro otras opciones en Polanco.');
  });

  it('removes an English not-found sentence written with a curly apostrophe after thanks', () => {
    expect(dropRepeatedNotFound(
      'Got it. I didn’t find Roma Norte. I can show you other options in Polanco.',
      [out("I couldn't find Roma Norte."), inn('thanks')],
    )).toBe('Got it. I can show you other options in Polanco.');
  });

  it('keeps the sentence when the lead names the thing again', () => {
    const reply = 'Entiendo. No encontré Roma Norte en el sistema. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias, y la de Roma Norte?')])).toBe(reply);
  });

  it('keeps the sentence when the thing is different', () => {
    const reply = 'Entiendo. No encontré Torre Reforma en el sistema. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('keeps the sentence the first time the assistant says it', () => {
    const reply = 'Entiendo. No encontré Roma Norte en el sistema. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [inn('hola')])).toBe(reply);
  });

  it('keeps the sentence when the lead has not answered the earlier message', () => {
    const reply = 'Entiendo. No encontré Roma Norte en el sistema. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [
      out('No encontré Roma Norte.'),
      out('Te comparto otra ficha.'),
      inn('gracias'),
    ])).toBe(reply);
  });

  it('keeps a sentence with pero encontré after the not-found part', () => {
    const reply = 'No encontré Roma Norte, pero sí Roma Sur.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte ni Roma Sur.'), inn('gracias')])).toBe(reply);
  });

  it('keeps the sentence when the next sentence starts with tampoco', () => {
    const reply = 'Entiendo. No encontré Roma Norte en el sistema. Tampoco tengo fotos de ella.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('keeps a sentence with a money amount', () => {
    const reply = 'Entiendo. No encontré Roma Norte, 4 millones. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('keeps a list item and the line that starts with a bullet', () => {
    const reply = 'Opciones:\n- No encontré Roma Norte en el sistema.\n- Te muestro Polanco.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('keeps a not-found sentence that has nothing left after the generic words are dropped', () => {
    const reply = 'No encontré casas. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [out('No encontré casas.'), inn('gracias')])).toBe(reply);
  });

  it('keeps the sentence when fewer than 4 words of 3+ letters would remain', () => {
    const reply = 'No encontré Roma Norte. Te muestro Polanco.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('does not treat no tengo fotos as a not-found sentence', () => {
    const reply = 'Entiendo. No tengo fotos de Roma Norte en el sistema. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [out('No tengo fotos de Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('keeps 3.º, 2.ª, a clock time with a.m. and a price around the cut', () => {
    expect(dropRepeatedNotFound(
      'Tu cita es a las 10:00 a. m. en el 3.º 2.ª piso. No encontré Roma Norte en el sistema. Renta de $4,120,500 al mes.',
      [out('No encontré Roma Norte.'), inn('gracias')],
    )).toBe('Tu cita es a las 10:00 a. m. en el 3.º 2.ª piso. Renta de $4,120,500 al mes.');
  });

  it('capitalizes the sentence after the cut', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. no encontré Roma Norte en el sistema. tenemos otras opciones en Polanco.',
      [out('No encontré Roma Norte.'), inn('gracias')],
    )).toBe('Entiendo. Tenemos otras opciones en Polanco.');
  });

  it('runs before dropRepeatedQuestion and both cut their sentence', () => {
    const messages = [
      out('No encontré Roma Norte.'),
      inn('gracias'),
      out('¿Cuál es tu presupuesto?'),
      inn('hasta 3 millones'),
    ];
    const reply = 'No encontré Roma Norte en el sistema. Tengo otras opciones en Polanco. ¿Cuál es tu presupuesto?';
    expect(dropRepeatedQuestion(dropRepeatedNotFound(reply, messages), messages)).toBe('Tengo otras opciones en Polanco.');
  });

  it('cuts when the only shared words of the earlier message were function words', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. No encontré Roma Norte en el sistema. Te muestro otras opciones en Polanco.',
      [out('No encontré Roma Norte con ese nombre.'), inn('gracias')],
    )).toBe('Entiendo. Te muestro otras opciones en Polanco.');
  });

  it('cuts an English sentence when the shared words were function words in the earlier message', () => {
    expect(dropRepeatedNotFound(
      'Got it. I didn’t find Roma Norte in the system. I can show you other options in Polanco.',
      [out("I couldn't find Roma Norte with that name."), inn('thanks')],
    )).toBe('Got it. I can show you other options in Polanco.');
  });

  it('keeps the sentence when the lead names it by any of its remaining words', () => {
    const reply = 'Entiendo. No encontré Roma Norte en el sistema. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [
      out('No encontré Roma Norte con ese nombre.'),
      inn('gracias, el del sistema?'),
    ])).toBe(reply);
  });

  it('keeps the sentence when the next one starts with sí and a verb', () => {
    const reply = 'Entiendo. No encontré Roma Norte en el sistema. Sí aparece Roma Norte en otra lista.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('cuts when the next one starts with Si, as if, without the accent and a verb', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. No encontré Roma Norte en el sistema. Si quieres, te muestro otras opciones en Polanco.',
      [out('No encontré Roma Norte.'), inn('gracias')],
    )).toBe('Entiendo. Si quieres, te muestro otras opciones en Polanco.');
  });

  it('keeps the sentence when an English contrast follows it after a semicolon', () => {
    const reply = 'Entiendo. No encontré Roma Norte en el sistema; there is Roma Norte in another list.';
    expect(dropRepeatedNotFound(reply, [out('No encontré Roma Norte.'), inn('gracias')])).toBe(reply);
  });

  it('cuts when an English contrast follows after a full stop', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. No encontré Roma Norte en el sistema. There is Roma Norte in another list.',
      [out('No encontré Roma Norte.'), inn('gracias')],
    )).toBe('Entiendo. There is Roma Norte in another list.');
  });

  it('keeps the sentence when the lead asks about the listing type it names', () => {
    const reply = 'Entiendo. No encontré una ficha en renta para Roma Norte. Te muestro otras opciones en Polanco.';
    expect(dropRepeatedNotFound(reply, [
      out('No encontré una ficha en renta para Roma Norte.'),
      inn('¿y en renta?'),
    ])).toBe(reply);
  });

  it('keeps the English sentence when the lead asks what about rent', () => {
    const reply = 'Got it. I didn’t find a rental listing for Roma Norte. I can show you other options in Polanco.';
    expect(dropRepeatedNotFound(reply, [
      out("I couldn't find a rental listing for Roma Norte."),
      inn('what about rent?'),
    ])).toBe(reply);
  });

  it('keeps the sentence when the lead names the thing in the plural', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. No encontré la casa Roma Norte en el sistema. Te muestro otras opciones en Polanco.',
      [out('No encontré Roma Norte.'), inn('gracias, ¿y las casas?')],
    )).toBe('Entiendo. No encontré la casa Roma Norte en el sistema. Te muestro otras opciones en Polanco.');
    expect(dropRepeatedNotFound(
      'Got it. I didn’t find a home in Roma Norte in the system. I can show you other options in Polanco.',
      [out("I couldn't find Roma Norte."), inn('do you have homes?')],
    )).toBe('Got it. I didn’t find a home in Roma Norte in the system. I can show you other options in Polanco.');
  });

  it('capitalizes the sentence after the cut when it opens with ¿', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. No encontré Roma Norte en el sistema. ¿me compartes otra ficha de Polanco?',
      [out('No encontré Roma Norte.'), inn('gracias')],
    )).toBe('Entiendo. ¿Me compartes otra ficha de Polanco?');
  });

  it('capitalizes the sentence after the cut when it opens with ¡', () => {
    expect(dropRepeatedNotFound(
      'Entiendo. No encontré Roma Norte en el sistema. ¡me alegra que preguntes por Polanco!',
      [out('No encontré Roma Norte.'), inn('gracias')],
    )).toBe('Entiendo. ¡Me alegra que preguntes por Polanco!');
  });
});
