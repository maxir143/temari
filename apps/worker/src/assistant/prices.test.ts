import { describe, expect, it } from 'vitest';
import { createPriceSources, leadWroteAmount, moneyAmounts, unbackedPrices } from './prices.ts';

function values(text: string): number[] {
  return moneyAmounts(text).map((amount) => amount.value);
}

describe('money amounts (docs/domains/assistant.md)', () => {
  it.each([
    // Spanish and English, MX and ES formats.
    ['$4,500,000.00 MXN', [4_500_000]],
    ['4.500.000,00 €', [4_500_000]],
    ['4.5 millones', [4_500_000]],
    ['4,5 M€', [4_500_000]],
    ['25 mil pesos', [25_000]],
    ['MXN 3,200,000', [3_200_000]],
    ['USD 450,000', [450_000]],
    ['450,000 dollars', [450_000]],
    ['2,500 EUR', [2_500]],
    ['4.5 million', [4_500_000]],
    ['25k MXN', [25_000]],
    // Several amounts in one text keep their order.
    ['El de 3,200,000 MXN o el de 4.5 millones.', [3_200_000, 4_500_000]],
    // Not money.
    ['180 m² de terreno', []],
    ['3 recámaras y 2 baños', []],
    ['la visita es el 2030-01-05 a las 10:00', []],
    ['teléfono +52 55 1234 5678', []],
    ['un interés del 3.5%', []],
    ['son 25 mil m2', []],
    ['3.2 MDP de presupuesto', [3_200_000]],
  ])('reads money in %s', (text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it('keeps the written precision of each amount', () => {
    expect(moneyAmounts('$4,500,000.00')[0]?.precision).toBe(0.01);
    expect(moneyAmounts('$4,500,000')[0]?.precision).toBe(1);
    expect(moneyAmounts('4.5 millones')[0]?.precision).toBe(100_000);
    expect(moneyAmounts('25 mil pesos')[0]?.precision).toBe(1_000);
  });
});

describe('unbacked prices (docs/domains/assistant.md)', () => {
  it('backs an amount equal to a source number', () => {
    expect(unbackedPrices('El precio es $3,200,000 MXN.', ['Depto Reforma, $3,200,000 MXN'])).toEqual([]);
    expect(unbackedPrices('Son 4.500.000,00 €.', ['Precio: 4,500,000.00 EUR'])).toEqual([]);
  });

  it('rounds the source number to the precision the text used', () => {
    expect(unbackedPrices('Cuesta 4.5 millones.', ['4,480,000 MXN'])).toEqual([]);
    expect(unbackedPrices('Cuesta $4.5 millones.', ['4,480,000 MXN'])).toEqual([]);
    expect(unbackedPrices('Cuesta $4,500,000.', ['4,480,000 MXN'])).toHaveLength(1);
  });

  it('accepts a header context written with a scale word', () => {
    expect(unbackedPrices('El precio es $3,200,000 MXN.', ['Depto Reforma, 2 recámaras, 3.2 MDP'])).toEqual([]);
    expect(unbackedPrices('El precio es $400,000 EUR.', ['Hasta 400 mil euros.'])).toEqual([]);
  });

  it('flags an invented or computed amount', () => {
    const sources = ['Depto Polanco, $3,200,000 MXN, 180 m²'];
    expect(unbackedPrices('Te queda en $2,500,000 MXN.', sources)).toHaveLength(1);
    expect(unbackedPrices('Son $17,778 por m².', sources)).toHaveLength(1);
  });

  it('ignores non-money numbers in the text', () => {
    expect(unbackedPrices('180 m², 3 recámaras, 10:00 y 3.5%.', [])).toEqual([]);
  });
});

describe('lead-written budget amounts (ITER-4)', () => {
  it('matches a standalone number and its thousands or millions shorthand', () => {
    expect(leadWroteAmount(['350 me parece bien'], 350)).toBe(true);
    expect(leadWroteAmount(['350 me parece bien'], 350_000)).toBe(true);
    expect(leadWroteAmount(['350 me parece bien'], 350_000_000)).toBe(true);
    expect(leadWroteAmount(['350.000 €'], 350_000)).toBe(true);
    expect(leadWroteAmount(['350.000 €'], 350)).toBe(false);
    expect(leadWroteAmount(['2.5 millones'], 2_500_000)).toBe(true);
  });

  it('does not match a number the lead did not write or a non-standalone number', () => {
    expect(leadWroteAmount(['¿Tienen opciones disponibles?'], 2_000_000)).toBe(false);
    expect(leadWroteAmount(['folio 350'], 350)).toBe(false);
    expect(leadWroteAmount(['180 m²'], 180)).toBe(false);
  });
});

describe('unbacked prices edge cases (ITER-3 review)', () => {
  it('reads the formats named in the plan', () => {
    expect(values('El precio es desde 3 millones.')).toEqual([3_000_000]);
    expect(values('Renta de $25,000 al mes.')).toEqual([25_000]);
    expect(unbackedPrices('El precio es 3.2 MDP.', ['3200000'])).toEqual([]);
    expect(unbackedPrices('El precio es 4,5 M€.', ['4500000 EUR'])).toEqual([]);
  });

  it.each([
    ['El precio es MXN3,200,000.', 3_200_000],
    ['El precio es USD450,000.', 450_000],
  ])('reads a currency code attached to the amount in %s', (text, expected) => {
    expect(values(text)).toEqual([expected]);
  });

  it.each([
    ['El precio es 2,500,000\nMXN.', 2_500_000],
    ['El precio es 2.5\nmillones.', 2_500_000],
  ])('reads an amount split by a line break in %s', (text, expected) => {
    expect(values(text)).toEqual([expected]);
  });

  it.each([
    'En 2025 $3,200,000 MXN.',
    'Tel +52 55 1234 5678 $3,200,000 MXN.',
  ])('does not read a year or phone before a price as money in %s', (text) => {
    expect(unbackedPrices(text, ['precio 3,200,000 MXN'])).toEqual([]);
  });

  it.each([
    ['Va de $2.5 a $3 millones.', 'de $2,500,000 a $3,000,000 MXN'],
    ['Va de $2,500,000 a $3,000,000 MXN.', 'de 2.5 a 3 millones de pesos'],
  ])('reads range prices sharing a currency or scale in %s', (text, source) => {
    expect(unbackedPrices(text, [source])).toEqual([]);
  });

  it.each([
    ['El precio es $180 MXN.', '180 m² de terreno'],
    ['El precio es $2,024 MXN.', 'año 2024'],
    ['El precio es $123,456 MXN.', 'https://cdn.example.com/fotos/123456.jpg'],
    ['Son $180 por m².', '180 m² de terreno'],
  ])('does not back a price with a non-money source number in %s', (text, source) => {
    expect(unbackedPrices(text, [source])).toHaveLength(1);
  });

  it('backs a price whose source writes the currency code attached', () => {
    expect(unbackedPrices('El precio es $3,200,000 MXN.', ['MXN3,200,000']))
      .toEqual([]);
  });

  it('does not back $200,000 from a source price of MXN3,200,000', () => {
    expect(unbackedPrices('El precio es $200,000 MXN.', ['MXN3,200,000']))
      .toHaveLength(1);
  });
});

describe('ids, phones and bare numbers (ITER-3C)', () => {
  it.each([
    'llámame al 5512345678',
    'Te marco al 5512345678',
    'folio 458712',
    'tu folio es 458712',
  ])('finds no money in %s', (text) => {
    expect(values(text)).toEqual([]);
  });

  it.each([
    ['código postal 11560, precio $3,200,000', [3_200_000]],
    ['C.P. 11560, precio $3,200,000', [3_200_000]],
    ['CP 11560, precio $3,200,000', [3_200_000]],
  ])('ignores a postal code before a price in %s', (text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it.each([
    ['El precio es 4200000', [4_200_000]],
    ['$5512345678', [5_512_345_678]],
  ])('still reads money in %s', (text, expected) => {
    expect(values(text)).toEqual(expected);
  });
});

describe('lead-written amount inside a reply question (ITER-14)', () => {
  it('backs a lead bare number only when the reply asks it as a question', () => {
    const question = createPriceSources();
    question.addLeadText('9');
    expect(question.unbacked('¿Son 9 millones?')).toEqual([]);

    const statement = createPriceSources();
    statement.addLeadText('9');
    expect(statement.unbacked('Son 9 millones.')).toHaveLength(1);

    const unwritten = createPriceSources();
    unwritten.addLeadText('Me interesa el departamento');
    expect(unwritten.unbacked('¿Son 9 millones?')).toHaveLength(1);
  });
});

describe('amounts written in words in source and lead texts', () => {
  it.each([
    ['treinta y cinco mil', '$35,000'],
    ['doscientos cincuenta mil', '$250,000'],
    ['un millón doscientos mil', '$1,200,000'],
    ['dos millones', '$2,000,000'],
    ['medio millón', '$500,000'],
    ['millón y medio', '$1,500,000'],
    ['un millón y medio', '$1,500,000'],
    ['dos millones y medio', '$2,500,000'],
    ['2 millones y medio', '$2,500,000'],
    ['half a million', '$500,000'],
    ['a million and a half', '$1,500,000'],
    ['two and a half million', '$2,500,000'],
    ['one hundred twenty-five thousand', '$125,000'],
    ['two hundred fifty thousand', '$250,000'],
  ])('backs the words %s as the digits %s', (words, digits) => {
    expect(unbackedPrices(`El precio es ${digits} MXN.`, [`Presupuesto ${words}`])).toEqual([]);
  });

  it('does not back a different amount written in words', () => {
    expect(unbackedPrices('El precio es $1,000,000 MXN.', ['dos millones'])).toHaveLength(1);
    expect(unbackedPrices('El precio es $2,500,000 MXN.', ['dos millones y medio pesos'])).toEqual([]);
    expect(unbackedPrices('El precio es $2,000,000 MXN.', ['dos millones y medio pesos'])).toHaveLength(1);
  });

  it('keeps a unit after a words amount as not money', () => {
    expect(unbackedPrices('El precio es $200,000 MXN.', ['doscientos mil metros'])).toHaveLength(1);
  });

  it('backs nothing for a phrase without a scale word or one that does not parse', () => {
    expect(unbackedPrices('El precio es $1,000,000 MXN.', ['un piso'])).toHaveLength(1);
    expect(unbackedPrices('El precio es $3,000 MXN.', ['tres mil millones'])).toHaveLength(1);
  });

  it('reads a lead budget written in words as its digits', () => {
    expect(leadWroteAmount(['un millón'], 1_000_000)).toBe(true);
    expect(leadWroteAmount(['medio millón'], 500_000)).toBe(true);
    expect(leadWroteAmount(['dos millones'], 1_000_000)).toBe(false);
    expect(leadWroteAmount(['un piso'], 1)).toBe(false);
  });

  it('does not rewrite words in the assistant text', () => {
    expect(values('El precio es un millón de pesos.')).toEqual([]);
  });
});

describe('scale words MM, mill, mdd (ITER-68)', () => {
  it.each([
    ['precio 9MM', [9_000_000]],
    ['tope de 9 MM', [9_000_000]],
    ['1,25MM', [1_250_000]],
    ['2,5 mill', [2_500_000]],
    ['2,5 mill.', [2_500_000]],
    ['6mdd', [6_000_000]],
    ['6 MDD', [6_000_000]],
    ['3,5 mdd de presupuesto', [3_500_000]],
    ['18 a 22 mill', [18_000_000, 22_000_000]],
    ['25-30MM', [25_000_000, 30_000_000]],
    ['6–7mdd', [6_000_000, 7_000_000]],
  ])('reads the scale word in %s', (text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it('keeps the written precision of MM and mill amounts', () => {
    expect(moneyAmounts('1,25MM')[0]?.precision).toBe(10_000);
    expect(moneyAmounts('9 MM')[0]?.precision).toBe(1_000_000);
    expect(moneyAmounts('2,5 mill')[0]?.precision).toBe(100_000);
  });

  it.each([
    'tiene 3000MM2 de terreno',
    'tiene 3000 mm² de terreno',
    'tiene 3000 mm2 de terreno',
    'grosor de 3 mm',
    'ancho de 14mm',
  ])('reads no money in %s', (text) => {
    expect(values(text)).toEqual([]);
  });

  it('backs a reply amount written with MM in the source', () => {
    expect(unbackedPrices('Tu presupuesto es $9 millones.', ['Presupuesto 9MM'])).toEqual([]);
    expect(unbackedPrices('Son $2.5 millones.', ['Presupuesto 2,5 mill.'])).toEqual([]);
    expect(unbackedPrices('Va de $18 a $22 millones.', ['Presupuesto 18 a 22 mill'])).toEqual([]);
  });

  it('does not back a reply amount from an MM2 area or a rounder MM amount', () => {
    expect(unbackedPrices('El precio es $3,000,000 MXN.', ['Depto 3000 MM2'])).toHaveLength(1);
    expect(unbackedPrices('Son $9.5 millones.', ['9MM'])).toHaveLength(1);
  });

  it('reads a lead budget written with MM as its amount', () => {
    expect(leadWroteAmount(['9MM'], 9_000_000)).toBe(true);
    expect(leadWroteAmount(['2,5 mill'], 2_500_000)).toBe(true);
    expect(leadWroteAmount(['6mdd'], 6_000_000)).toBe(true);
    expect(leadWroteAmount(['3000MM2'], 3_000)).toBe(false);
  });
});

describe('apostrophe thousands (ITER-68)', () => {
  it.each([
    ["$21’750,000", [21_750_000]],
    ["$4'210,000.00", [4_210_000]],
    ["$7’300", [7_300]],
    ['precio 4’210.000 MXN', [4_210_000]],
    ['precio 12´900 MXN', [12_900]],
  ])('groups the thousands in %s', (text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it('keeps the written precision of an apostrophe amount', () => {
    expect(moneyAmounts("$4'210,000.00")[0]?.precision).toBe(0.01);
    expect(moneyAmounts('$21’750,000')[0]?.precision).toBe(1);
  });

  it.each([
    ['mide 6\'2" de alto', []],
    ['en el \'98 se vendió', []],
    ['a las 10\'30 del día', []],
  ])('does not read feet, years or minutes as money in %s', (text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it('backs a reply amount written with an apostrophe from a source number', () => {
    expect(unbackedPrices('El precio es $21’750,000.', ['21750000 MXN'])).toEqual([]);
    expect(unbackedPrices('El precio es $21’750,000.', ['21,000,000 MXN'])).toHaveLength(1);
  });
});

describe('changed prices', () => {
  /** A chat that quoted 3,000,000 and a change from 3,000,000 to 2,800,000. */
  function sourcesWithChange(): ReturnType<typeof createPriceSources> {
    const sources = createPriceSources();
    sources.addHistory('Te comparto la casa en $3,000,000 MXN.');
    sources.addPriceSteps([{ from: 3_000_000, to: 2_800_000 }]);
    return sources;
  }

  it('refuses an old amount that only the chat history gave', () => {
    const sources = sourcesWithChange();

    expect(sources.unbacked('Costaba $3,000,000 MXN.').map((amount) => amount.value)).toEqual([3_000_000]);
    expect(sources.unbacked('Ahora cuesta $2,800,000 MXN.')).toEqual([]);
  });

  it('accepts "de X a Y" and "from X to Y" with the change amounts', () => {
    const sources = sourcesWithChange();

    expect(sources.unbacked('Bajó de $3,000,000 MXN a $2,800,000 MXN.')).toEqual([]);
    expect(sources.unbacked('It went from $3,000,000 MXN to $2,800,000 MXN.')).toEqual([]);
  });

  it('refuses the old amount when the new one is only in another sentence', () => {
    const sources = sourcesWithChange();

    expect(sources.unbacked('Antes costaba $3,000,000 MXN. Ahora $2,800,000 MXN.').map((amount) => amount.value))
      .toEqual([3_000_000]);
  });

  it('keeps an amount that is no change old backed by the chat history', () => {
    const sources = createPriceSources();
    sources.addHistory('La renta es $25,000 MXN.');
    sources.addPriceSteps([{ from: 3_000_000, to: 2_800_000 }]);

    expect(sources.unbacked('Renta de $25,000 MXN.')).toEqual([]);
  });

  it('keeps an old amount that another source gave backed', () => {
    const sources = createPriceSources();
    sources.addHistory('Te comparto la casa en $3,000,000 MXN.');
    sources.addFreeText('precio de lista 3,000,000 MXN');
    sources.addPriceSteps([{ from: 3_000_000, to: 2_800_000 }]);

    expect(sources.unbacked('Costaba $3,000,000 MXN.')).toEqual([]);
  });

  it('refuses the middle price of two steps', () => {
    const sources = createPriceSources();
    sources.addHistory('Estaba en $3,000,000 MXN, luego en $2,900,000 MXN.');
    sources.addPriceSteps([{ from: 3_000_000, to: 2_900_000 }, { from: 2_900_000, to: 2_800_000 }]);

    expect(sources.unbacked('Costaba $2,900,000 MXN.').map((amount) => amount.value)).toEqual([2_900_000]);
    expect(sources.unbacked('Ahora $2,800,000 MXN.')).toEqual([]);
  });

  it('accepts the old price the steps return to, and "de X a Y" from a replaced price', () => {
    const sources = createPriceSources();
    sources.addHistory('Te comparto la casa en $3,000,000 MXN y luego en $2,900,000 MXN.');
    sources.addPriceSteps([{ from: 3_000_000, to: 2_900_000 }, { from: 2_900_000, to: 3_000_000 }]);

    expect(sources.unbacked('Sigue en $3,000,000 MXN.')).toEqual([]);
    expect(sources.unbacked('Costaba $2,900,000 MXN.').map((amount) => amount.value)).toEqual([2_900_000]);
    expect(sources.unbacked('Bajó de $2,900,000 MXN a $3,000,000 MXN.')).toEqual([]);
  });
});
