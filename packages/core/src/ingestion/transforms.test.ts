import { TRANSFORM_OP_META, csvTransform, type CsvMapping } from '@temari/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyMapping,
  applyTransform,
  canChain,
  invalidChains,
  unmappedHeaders,
} from './transforms.ts';

function map(row: Record<string, string>, mapping: CsvMapping, target: 'lead' | 'property' = 'lead') {
  return applyMapping(row, mapping, target);
}

describe('applyMapping', () => {
  it('writes dotted target paths as nested objects', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'name', columns: ['Nombre'], mode: 'single' },
        { target: 'operations.sale.price', columns: ['Precio'], mode: 'single', transforms: [{ op: 'parse_number' }] },
      ],
    };

    expect(map({ Nombre: 'Casa Roma', Precio: '2500000' }, mapping, 'property'))
      .toEqual({
        values: { name: 'Casa Roma', operations: { sale: { price: 2500000 } } },
        errors: [],
      });
  });

  it('turns an empty cell into null, and the default op fills it', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'subtype', columns: ['Tipo'], mode: 'single' },
        { target: 'kind', columns: ['Clase'], mode: 'single', transforms: [{ op: 'default', value: 'casa' }] },
      ],
    };

    expect(map({ Tipo: '   ', Clase: '' }, mapping, 'property').values)
      .toEqual({ subtype: null, kind: 'casa' });
  });

  it('does not let the default op override a non-empty cell', () => {
    const mapping: CsvMapping = {
      fields: [{
        target: 'kind',
        columns: ['Clase'], mode: 'single',
        transforms: [{ op: 'default', value: 'casa' }],
      }],
    };

    expect(map({ Clase: 'terreno' }, mapping, 'property').values).toEqual({ kind: 'terreno' });
  });

  it('empties a cell whose value matches empty_if, ignoring case and spaces', () => {
    const mapping: CsvMapping = {
      fields: [{
        target: 'subtype',
        columns: ['Tipo'], mode: 'single',
        transforms: [{ op: 'empty_if', values: ['-', 'N/A'] }],
      }],
    };

    expect(map({ Tipo: ' n/a ' }, mapping, 'property').values).toEqual({ subtype: null });
    expect(map({ Tipo: 'Casa' }, mapping, 'property').values).toEqual({ subtype: 'Casa' });
  });

  it('runs the chain after empty_if, so a default or parse can follow it', () => {
    const mapping: CsvMapping = {
      fields: [{
        target: 'operations.sale.price',
        columns: ['Precio'],
        mode: 'single',
        transforms: [{ op: 'empty_if', values: ['N/A'] }, { op: 'default', value: '0' }, { op: 'parse_number' }],
      }],
    };

    expect(map({ Precio: 'N/A' }, mapping, 'property').values)
      .toEqual({ operations: { sale: { price: 0 } } });
    expect(invalidChains({
      fields: [{
        target: 'price',
        columns: ['Precio'],
        mode: 'single',
        transforms: [{ op: 'empty_if', values: ['N/A'] }, { op: 'parse_number' }],
      }],
    })).toEqual([]);
  });

  it('parses Spanish and English grouped numbers', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'operations.sale.price', columns: ['Precio'], mode: 'single', transforms: [{ op: 'parse_number' }] },
      ],
    };

    expect(map({ Precio: '1.234,56' }, mapping, 'property').values)
      .toEqual({ operations: { sale: { price: 1234.56 } } });
    expect(map({ Precio: '1,234.56' }, mapping, 'property').values)
      .toEqual({ operations: { sale: { price: 1234.56 } } });
    expect(map({ Precio: '2.500' }, mapping, 'property').values)
      .toEqual({ operations: { sale: { price: 2500 } } });
    expect(map({ Precio: '2,50' }, mapping, 'property').values)
      .toEqual({ operations: { sale: { price: 2.5 } } });
  });

  it('reports an unparseable number as a null cell plus an error', () => {
    const mapping: CsvMapping = {
      fields: [{ target: 'latitude', columns: ['Lat'], mode: 'single', transforms: [{ op: 'parse_number' }] }],
    };

    expect(map({ Lat: 'norte' }, mapping, 'property'))
      .toEqual({ values: { latitude: null }, errors: ['latitude: not a number: norte'] });
  });

  it('parses ISO and Spanish dates plus an explicit format', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'a', columns: ['A'], mode: 'single', transforms: [{ op: 'parse_date' }] },
        { target: 'b', columns: ['B'], mode: 'single', transforms: [{ op: 'parse_date' }] },
        { target: 'c', columns: ['C'], mode: 'single', transforms: [{ op: 'parse_date', format: 'yyyy/mm/dd' }] },
      ],
    };

    expect(map({ A: '2026-12-03', B: '03/12/2026', C: '2026/12/03' }, mapping).values)
      .toEqual({
        a: '2026-12-03T00:00:00.000Z',
        b: '2026-12-03T00:00:00.000Z',
        c: '2026-12-03T00:00:00.000Z',
      });
  });

  it('rejects an impossible date with an error', () => {
    const mapping: CsvMapping = {
      fields: [{ target: 'a', columns: ['A'], mode: 'single', transforms: [{ op: 'parse_date' }] }],
    };

    expect(map({ A: '31/02/2026' }, mapping)).toEqual({
      values: { a: null },
      errors: ['a: invalid date: 31/02/2026'],
    });
  });

  it('parses Spanish booleans case-insensitively', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'consent.marketing', columns: ['M'], mode: 'single', transforms: [{ op: 'parse_bool' }] },
        { target: 'consent.whatsapp', columns: ['W'], mode: 'single', transforms: [{ op: 'parse_bool' }] },
      ],
    };

    expect(map({ M: 'Sí', W: 'NO' }, mapping).values)
      .toEqual({ consent: { marketing: true, whatsapp: false } });
  });

  it('applies a constant source to every row, ignoring any columns', () => {
    const mapping: CsvMapping = {
      fields: [{ target: 'source_ref', columns: [], mode: 'constant', value: 'web' }],
    };

    expect(map({ Otra: 'nombre' }, mapping)).toEqual({
      values: { source_ref: 'web' },
      errors: [],
    });
    expect(map({}, mapping).values).toEqual({ source_ref: 'web' });
  });

  it('remaps enum values and reports an unmapped value without a default', () => {
    const mapping: CsvMapping = {
      fields: [{
        target: 'active',
        columns: ['Estado'], mode: 'single',
        transforms: [{ op: 'enum_remap', map: { vendido: 'closed' }, default: 'available' }],
      }],
    };
    const strict: CsvMapping = {
      fields: [{
        target: 'active',
        columns: ['Estado'], mode: 'single',
        transforms: [{ op: 'enum_remap', map: { vendido: 'closed' } }],
      }],
    };

    expect(map({ Estado: 'vendido' }, mapping, 'property').values).toEqual({ active: 'closed' });
    expect(map({ Estado: 'otro' }, mapping, 'property').values).toEqual({ active: 'available' });
    expect(map({ Estado: 'otro' }, strict, 'property')).toEqual({
      values: { active: null },
      errors: ['active: unmapped value: otro'],
    });
  });

  it('drops the columns no mapping reads', () => {
    const mapping: CsvMapping = {
      fields: [{ target: 'contacts.email', columns: ['Correo'], mode: 'single' }],
    };

    expect(map(
      { Correo: 'marta@example.test', Presupuesto: '{"max":3}', Zona: 'Roma' },
      mapping,
    ).values).toEqual({ contacts: { email: 'marta@example.test' } });
  });

  it('joins and splits cells, and replaces text', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'name', columns: ['_'], mode: 'single', transforms: [{ op: 'concat', separator: ' ', from: ['First', 'Last'] }] },
        { target: 'source_ref', columns: ['Code'], mode: 'single', transforms: [{ op: 'split', separator: '-', index: 1 }] },
        { target: 'subtype', columns: ['Kind'], mode: 'single', transforms: [{ op: 'replace', find: 'Casa ', replaceWith: '' }] },
      ],
    };

    expect(map({ First: 'Adán', Last: 'López', Code: 'MX-42', Kind: 'Casa Roma' }, mapping).values)
      .toEqual({ name: 'Adán López', source_ref: '42', subtype: 'Roma' });
  });

  it('reads the first non-empty column in chain mode', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'contacts.phone', columns: ['Móvil', 'Teléfono', 'Otro'], mode: 'chain' },
        { target: 'contacts.email', columns: ['Correo', 'Correo alt'], mode: 'chain' },
      ],
    };

    expect(map({ Móvil: '  ', Teléfono: '5297513644', Otro: '5555555555' }, mapping).values)
      .toEqual({ contacts: { phone: '5297513644', email: null } });
  });

  it('fills an empty chain with the default op', () => {
    const mapping: CsvMapping = {
      fields: [
        {
          target: 'contacts.phone',
          columns: ['Móvil', 'Teléfono'],
          mode: 'chain',
          transforms: [{ op: 'default', value: 'sin teléfono' }],
        },
      ],
    };

    expect(map({ Móvil: '', Teléfono: '   ' }, mapping).values)
      .toEqual({ contacts: { phone: 'sin teléfono' } });
  });

  it('joins non-empty columns in concat mode and skips the empty ones', () => {
    const mapping: CsvMapping = {
      fields: [
        {
          target: 'name',
          columns: ['Calle', 'Número', 'Colonia'],
          mode: 'concat',
          separator: ',',
        },
      ],
    };

    expect(map({ Calle: 'Roma', Número: ' 42 ', Colonia: '' }, mapping).values)
      .toEqual({ name: 'Roma,42' });
    expect(map({ Calle: '', Número: '', Colonia: '' }, mapping).values).toEqual({ name: null });
  });

  it('runs the transforms on the resolved concat value', () => {
    const mapping: CsvMapping = {
      fields: [
        {
          target: 'name',
          columns: ['Calle', 'Número'],
          mode: 'concat',
          separator: ' ',
          transforms: [{ op: 'upper' }],
        },
      ],
    };

    expect(map({ Calle: 'roma', Número: '42' }, mapping).values).toEqual({ name: 'ROMA 42' });
  });

  it('traces the source columns and every transform step when asked', () => {
    const mapping: CsvMapping = {
      fields: [
        {
          target: 'operations.sale.price',
          columns: ['Precio', 'Precio alt'],
          mode: 'chain',
          transforms: [{ op: 'trim' }, { op: 'parse_number' }],
        },
        { target: 'subtype', columns: ['Tipo'], mode: 'single' },
      ],
    };

    const mapped = applyMapping(
      { Precio: '', 'Precio alt': ' 2500000 ', Tipo: '   ' },
      mapping,
      'property',
      { trace: true },
    );

    expect(mapped.trace).toEqual({
      'operations.sale.price': {
        source: {
          columns: [
            { column: 'Precio', value: '' },
            { column: 'Precio alt', value: ' 2500000 ' },
          ],
          resolved: '2500000',
        },
        steps: [
          { op: 'trim', before: '2500000', after: '2500000' },
          { op: 'parse_number', before: '2500000', after: 2500000 },
        ],
      },
      subtype: {
        source: { columns: [{ column: 'Tipo', value: '   ' }], resolved: null },
      },
    });
  });

  it('leaves the trace out unless it is requested', () => {
    const mapping: CsvMapping = {
      fields: [{ target: 'name', columns: ['Nombre'], mode: 'single' }],
    };

    expect(map({ Nombre: 'Marta' }, mapping)).toEqual({
      values: { name: 'Marta' },
      errors: [],
    });
  });

  it('counts every column of a chain or concat source as mapped', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'contacts.phone', columns: ['Móvil', 'Teléfono'], mode: 'chain' },
        { target: 'name', columns: ['Calle', 'Número'], mode: 'concat', separator: ' ' },
      ],
    };

    expect(unmappedHeaders(mapping, ['Móvil', 'Teléfono', 'Calle', 'Número', 'Colonia']))
      .toEqual(['Colonia']);
  });
});

describe('transform op registry', () => {
  // Derived from the union, so adding an op without a meta entry fails here.
  const ops = csvTransform.options.map((option) => option.shape.op.value);

  it('describes every op in the union and nothing else', () => {
    expect([...ops].sort()).toEqual(Object.keys(TRANSFORM_OP_META).sort());
  });

  it('runs every declared example through the engine', () => {
    for (const [op, meta] of Object.entries(TRANSFORM_OP_META)) {
      const transform = csvTransform.parse({ op, ...meta.example.args });
      const result = applyTransform(transform, meta.example.value, meta.example.row ?? {});

      expect({ op, result }).toEqual({ op, result: { value: meta.example.out } });
    }
  });

  it('labels every op in Spanish with an example', () => {
    for (const meta of Object.values(TRANSFORM_OP_META)) {
      expect(meta.label.trim()).not.toBe('');
      expect(meta.example).toHaveProperty('out');
    }
  });
});

describe('canChain', () => {
  it('lets text ops follow each other and refuses a text op after a number', () => {
    expect(canChain('text', 'trim')).toBe(true);
    expect(canChain('number', 'trim')).toBe(false);
    expect(canChain('text', 'parse_number')).toBe(true);
    expect(canChain('date', 'parse_number')).toBe(false);
  });

  it('accepts an any-input op after any kind', () => {
    expect(canChain('number', 'concat')).toBe(true);
  });

  it('reports the fields whose chain reads the wrong kind', () => {
    const mapping: CsvMapping = {
      fields: [
        { target: 'name', columns: ['Nombre'], mode: 'single', transforms: [{ op: 'trim' }] },
        {
          target: 'operations.sale.price',
          columns: ['Precio'],
          mode: 'single',
          transforms: [{ op: 'parse_number' }, { op: 'trim' }],
        },
      ],
    };

    expect(invalidChains(mapping)).toEqual(['operations.sale.price: trim no puede leer number']);
  });
});
