import { describe, expect, it } from 'vitest';
import { csvMapper, csvSourceMapper } from './mapper.ts';

const NAME = 'Marta Escobar Griego';
const EMAIL = 'Yamileth.CarreroCarreon@nearbpo.com';
const PHONE = '5297-513-644';

describe('csvMapper', () => {
  it('maps the configured headers with source csv and lowercased contact labels', () => {
    const row = {
      'Full Name': NAME,
      'Work Phone': PHONE,
      Email: EMAIL,
      Budget: '3M',
    };

    expect(csvMapper({
      row,
      mapping: {
        name: 'Full Name',
        phones: ['Work Phone'],
        emails: ['Email'],
        attributes: ['Budget'],
      },
    })).toEqual({
      name: NAME,
      contacts: [
        { kind: 'phone', value: PHONE, label: 'work phone' },
        { kind: 'email', value: EMAIL, label: 'email' },
      ],
      source: 'csv',
      metadata: { Budget: '3M' },
    });
  });

  it('joins first and last name headers when there is no full-name header', () => {
    const mapped = csvMapper({
      row: { First: 'Adán', Last: 'López Collado', Email: EMAIL },
      mapping: { first_name: 'First', last_name: 'Last', emails: ['Email'] },
    });

    expect(mapped.name).toBe('Adán López Collado');
    expect(mapped.contacts).toEqual([{ kind: 'email', value: EMAIL, label: 'email' }]);
  });

  it('skips empty contact cells and throws when no contact remains', () => {
    expect(() => csvMapper({
      row: { Phone: '', Email: '  ' },
      mapping: { phones: ['Phone'], emails: ['Email'] },
    })).toThrow('sin teléfono ni correo');
  });
});

describe('csvSourceMapper', () => {
  const values = {
    row: { Nombre: 'Casa Roma' },
    row_index: 7,
    values: { name: 'Casa Roma', kind: 'casa', active: 'vendido' },
  };

  it('maps pre-mapped values to a lead neutral shape', () => {
    expect(csvSourceMapper({
      row: {},
      row_index: 1,
      target: 'lead',
      values: {
        name: 'Marta',
        contacts: { email: 'marta@example.test' },
        attributes: { budget: 3 },
      },
    })).toEqual({
      lead: {
        name: 'Marta',
        contacts: [{ kind: 'email', value: 'marta@example.test' }],
        source: 'csv',
      },
    });
  });

  it('ignores the values of columns no mapping read', () => {
    const mapped = csvSourceMapper({
      row_index: 1,
      target: 'lead',
      values: { contacts: { phone: '5297513644' }, attributes: { budget: 3 } },
    });

    expect(mapped).toEqual({
      lead: { contacts: [{ kind: 'phone', value: '5297513644' }], source: 'csv' },
    });
  });

  it('maps a lead ref_id to ref_source csv', () => {
    expect(csvSourceMapper({
      row_index: 1,
      target: 'lead',
      values: {
        name: 'Marta',
        ref_id: 'CSV-7',
        contacts: { email: 'marta@example.test' },
      },
    })).toEqual({
      lead: {
        name: 'Marta',
        ref_source: 'csv',
        ref_id: 'CSV-7',
        contacts: [{ kind: 'email', value: 'marta@example.test' }],
        source: 'csv',
      },
    });
  });

  it('maps pre-mapped values to a property neutral shape without a ref when ref_id is absent', () => {
    const mapped = csvSourceMapper({ ...values, target: 'property' }) as {
      property: Record<string, unknown>;
    };

    expect(mapped.property).toMatchObject({
      kind: 'house',
      name: 'Casa Roma',
      active: false,
    });
    expect(mapped.property).not.toHaveProperty('ref_source');
    expect(mapped.property).not.toHaveProperty('ref_id');
    expect(mapped.property).not.toHaveProperty('metadata');
  });

  it('maps a property ref_id to ref_source csv', () => {
    expect(csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: { name: 'Casa Roma', kind: 'casa', ref_id: 'CSV-7' },
    })).toEqual({
      property: {
        observed_at: expect.any(String),
        observed_scope: 'detail',
        ref_source: 'csv',
        ref_id: 'CSV-7',
        kind: 'house',
        name: 'Casa Roma',
      },
    });
  });

  it('maps vendido to inactive, Disponible to active and an empty cell to no flag', () => {
    const statusOf = (active: string | boolean | undefined) => (csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: { name: 'X', kind: 'casa', ...(active !== undefined ? { active } : {}) },
    }) as { property: Record<string, unknown> }).property;

    expect(statusOf('vendido').active).toBe(false);
    expect(statusOf('Disponible').active).toBe(true);
    expect(statusOf('')).not.toHaveProperty('active');
    expect(statusOf(undefined)).not.toHaveProperty('active');
    // parse_bool produces a real boolean; it must reach the flag untouched
    expect(statusOf(true).active).toBe(true);
    expect(statusOf(false).active).toBe(false);
  });

  it('keeps a boolean address_private from parse_bool on a mapped address', () => {
    const mapped = csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: {
        name: 'X', kind: 'casa',
        location: { address: 'Av. Reforma 120', address_private: true },
      },
    }) as { property: { location: Record<string, unknown> } };
    expect(mapped.property.location).toMatchObject({ address: 'Av. Reforma 120', address_private: true });
  });

  it('omits operations when a row maps only a maintenance fee', () => {
    const mapped = csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: {
        name: 'X', kind: 'casa',
        financials: { maintenance_fee: { amount: 2500, currency: 'MXN' } },
      },
    }) as { property: { financials: Record<string, unknown> } };
    // absent offer input is not an explicit empty offer list: core keeps the stored offers
    expect(mapped.property.financials).toEqual({
      charges: [{ kind: 'maintenance_fee', amount: 2500, currency: 'MXN', period: 'month' }],
    });
  });

  it('maps the new property targets into location, financials and specs', () => {
    const mapped = csvSourceMapper({
      row_index: 3,
      target: 'property',
      values: {
        name: 'Depa Roma',
        kind: 'unit',
        subtype: 'Departamento',
        use: 'Residencial',
        description: 'Luminoso',
        active: 'disponible',
        location: { latitude: 19.42, longitude: -99.16, address: 'Av. Reforma 120' },
        financials: {
          sale: { price: 8950000, currency: 'MXN' },
          rental: { price: 32000, currency: 'MXN' },
        },
        specs: {
          bedrooms: 3,
          bathrooms: 2,
          half_bathrooms: 1,
          parking_spaces: 2,
          built_area: 120,
          lot_area: 200,
          year_built: 2015,
        },
      },
    }) as { property: Record<string, unknown> };

    expect(mapped.property).toEqual({
      observed_at: expect.any(String),
      observed_scope: 'detail',
      kind: 'unit',
      subtype: 'apartment',
      use: 'residential',
      name: 'Depa Roma',
      description: 'Luminoso',
      active: true,
      // An implicit private flag never moves: a CSV row without the word omits it.
      location: { latitude: 19.42, longitude: -99.16, address: 'Av. Reforma 120' },
      financials: {
        operations: [
          { type: 'sale', price: 8950000, price_on_request: false, currency: 'MXN', price_basis: 'total' },
          { type: 'rental', price: 32000, price_on_request: false, currency: 'MXN', price_basis: 'total' },
        ],
      },
      specs: [
        { key: 'bedrooms', scope: 'unit', value: 3, unit: undefined },
        { key: 'bathrooms', scope: 'unit', value: 2, unit: undefined },
        { key: 'half_bathrooms', scope: 'unit', value: 1, unit: undefined },
        { key: 'parking_spaces', scope: 'unit', value: 2, unit: undefined },
        { key: 'built_area', scope: 'unit', value: 120, unit: undefined },
        { key: 'lot_area', scope: 'unit', value: 200, unit: undefined },
        { key: 'year_built', scope: 'unit', value: 2015, unit: undefined },
      ],
    });
  });

  it('maps a mantenimiento column to a monthly maintenance_fee charge with the row currency', () => {
    const mapped = csvSourceMapper({
      row_index: 5,
      target: 'property',
      values: {
        name: 'Depa Cargo',
        kind: 'unit',
        financials: {
          rental: { price: 32000, currency: 'MXN' },
          maintenance_fee: { amount: 2500 },
        },
      },
    }) as { property: { financials?: { operations: unknown[]; charges?: Array<Record<string, unknown>> } } };
    expect(mapped.property.financials?.charges).toEqual([
      { kind: 'maintenance_fee', amount: 2500, currency: 'MXN', period: 'month' },
    ]);

    // A fee currency of its own wins; with no currency anywhere the charge is skipped.
    const own = csvSourceMapper({
      row_index: 6,
      target: 'property',
      values: {
        name: 'Depa Cargo USD',
        kind: 'unit',
        financials: {
          rental: { price: 800, currency: 'USD' },
          maintenance_fee: { amount: 120, currency: 'usd' },
        },
      },
    }) as { property: { financials?: { charges?: Array<Record<string, unknown>> } } };
    expect(own.property.financials?.charges).toEqual([
      { kind: 'maintenance_fee', amount: 120, currency: 'USD', period: 'month' },
    ]);

    const noCurrency = csvSourceMapper({
      row_index: 7,
      target: 'property',
      values: {
        name: 'Depa Sin Moneda',
        kind: 'unit',
        financials: { maintenance_fee: { amount: 2500 } },
      },
    }) as { property: { financials?: { charges?: unknown[] } } };
    expect(noCurrency.property.financials).toBeUndefined();
  });

  it('resolves kind words the vocabulary knows, including departamento → unit', () => {
    const kindOf = (kind: string) => (csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: { name: 'X', kind },
    }) as { property: { kind: string } }).property.kind;

    expect(kindOf('Terreno')).toBe('terrain');
    expect(kindOf('casa')).toBe('house');
    expect(kindOf('edificio')).toBe('building');
    expect(kindOf('desarrollo')).toBe('development');
    expect(kindOf('Departamento')).toBe('unit');
    // MX feeds list "Bodega" as a warehouse: the bare word resolves to building/warehouse only.
    expect(kindOf('bodega')).toBe('building');
    expect(() => csvSourceMapper({ row_index: 1, target: 'property', values: { name: 'X', kind: 'zeppelin' } }))
      .toThrow('Tipo de propiedad desconocido: "zeppelin"');
  });

  it('resolves Bodega to building/warehouse and Bodega individual to unit/storage', () => {
    const subtypeOf = (kind: string, subtype: string) => (csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: { name: 'X', kind, subtype },
    }) as { property: { kind: string; subtype?: string } }).property;

    expect(subtypeOf('edificio', 'Bodega')).toMatchObject({ kind: 'building', subtype: 'warehouse' });
    expect(subtypeOf('unidad', 'Bodega individual')).toMatchObject({ kind: 'unit', subtype: 'storage' });
  });

  it('maps a price-on-request cell to the flag with no price', () => {
    const mapped = csvSourceMapper({
      row_index: 9,
      target: 'property',
      values: {
        name: 'Depa Consulta',
        kind: 'unit',
        financials: { sale: { price: 'Precio a consultar', currency: 'mxn' } },
      },
    }) as { property: { financials?: { operations?: Array<Record<string, unknown>> } } };
    expect(mapped.property.financials?.operations).toEqual([
      { type: 'sale', price_on_request: true, currency: 'MXN', price_basis: 'total' },
    ]);
  });

  it('sends unknown subtype and use wording to the description instead of refusing the row', () => {
    const mapped = csvSourceMapper({
      row_index: 5,
      target: 'property',
      values: { name: 'Loft Centro', kind: 'unit', subtype: 'Dúplex aéreo', use: 'Cultural' },
    }) as { property: { subtype?: string; use?: string; description: string } };

    expect(mapped.property.subtype).toBeUndefined();
    expect(mapped.property.use).toBeUndefined();
    expect(mapped.property.description).toBe('Dúplex aéreo; Cultural');
  });

  it('drops a lone coordinate and keeps the address', () => {
    const mapped = csvSourceMapper({
      row_index: 2,
      target: 'property',
      values: { name: 'Casa Sur', kind: 'house', location: { latitude: 19.4, address: 'Sur 10' } },
    }) as { property: { location: Record<string, unknown> } };

    expect(mapped.property.location).toEqual({ address: 'Sur 10' });
  });

  it('maps the three place targets into location', () => {
    const mapped = csvSourceMapper({
      row_index: 4,
      target: 'property',
      values: {
        name: 'Casa Roma',
        kind: 'casa',
        location: { state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte' },
      },
    }) as { property: { location: Record<string, unknown> } };

    expect(mapped.property.location).toEqual({
      state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Roma Norte',
    });
  });

  it('maps explicit address_private words and omits anything else', () => {
    const flagOf = (value: string | undefined) => {
      const mapped = csvSourceMapper({
        row_index: 1,
        target: 'property',
        values: {
          name: 'X', kind: 'casa',
          ...(value !== undefined ? { location: { address: 'Sur 10', address_private: value } } : {}),
        },
      }) as { property: { location?: Record<string, unknown> } };
      return mapped.property.location?.address_private;
    };

    expect(flagOf('privada')).toBe(true);
    expect(flagOf('Sí')).toBe(true);
    expect(flagOf('publica')).toBe(false);
    expect(flagOf('No')).toBe(false);
    expect(flagOf('quizá')).toBeUndefined();
    expect(flagOf(undefined)).toBeUndefined();
  });

  it('keeps the legacy row and mapping payload working', () => {
    expect(csvSourceMapper({
      row: { Email: 'marta@example.test' },
      mapping: { emails: ['Email'], phones: [], attributes: [] },
    })).toMatchObject({
      lead: { contacts: [{ kind: 'email', value: 'marta@example.test', label: 'email' }] },
    });
  });

  it('throws only for a structurally impossible property row', () => {
    expect(() => csvSourceMapper({ row_index: 1, target: 'property', values: { name: 'X' } }))
      .toThrow('Tipo de propiedad desconocido: ""');
    expect(() => csvSourceMapper({ row_index: 1, target: 'property', values: { kind: 'casa' } }))
      .toThrow('Falta el nombre de la propiedad');
  });

  it('names the Spanish operation label when the currency is missing', () => {
    expect(() => csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: { name: 'X', kind: 'casa', financials: { sale: { price: 100, currency: 'MX' } } },
    })).toThrow('La operación venta necesita una moneda de 3 letras (por ejemplo MXN)');
    expect(() => csvSourceMapper({
      row_index: 1,
      target: 'property',
      values: { name: 'X', kind: 'casa', financials: { rental: { price: 100 } } },
    })).toThrow('La operación renta necesita una moneda de 3 letras (por ejemplo MXN)');
  });
});
