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
      attributes: { Budget: '3M' },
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
    values: { name: 'Casa Roma', kind: 'casa', status: 'vendido' },
  };

  it('maps pre-mapped values to a lead neutral shape', () => {
    expect(csvSourceMapper({
      row: {},
      row_index: 1,
      target: 'lead',
      values: {
        name: 'Marta',
        contacts: { email: 'marta@example.test' },
        consent: { marketing: true },
        attributes: { budget: 3 },
      },
    })).toEqual({
      lead: {
        name: 'Marta',
        contacts: [{ kind: 'email', value: 'marta@example.test' }],
        source: 'csv',
        consent: { marketing: true },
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

  it('maps pre-mapped values to a property neutral shape with a synthetic external id', () => {
    const mapped = csvSourceMapper({ ...values, target: 'property' }) as {
      property: Record<string, unknown>;
    };

    expect(mapped.property).toMatchObject({
      external: { source: 'csv', external_id: 'csv:7' },
      kind: 'house',
      name: 'Casa Roma',
      status: 'closed',
    });
    expect(mapped.property).not.toHaveProperty('metadata');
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
      .toThrow('unknown property kind');
    expect(() => csvSourceMapper({ row_index: 1, target: 'property', values: { kind: 'casa' } }))
      .toThrow('no property name');
  });
});
