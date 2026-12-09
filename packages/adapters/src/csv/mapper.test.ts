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
    values: { name: 'Casa Roma', kind: 'casa', status: 'vendido', metadata: { rooms: 3 } },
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
        attributes: { budget: 3 },
      },
    });
  });

  it('maps pre-mapped values to a property neutral shape with a synthetic external id', () => {
    const mapped = csvSourceMapper({ ...values, target: 'property' }) as {
      property: Record<string, unknown>;
    };

    expect(mapped.property).toMatchObject({
      external: { source: 'csv', external_id: 'csv:7', metadata: { rooms: 3 } },
      kind: 'house',
      name: 'Casa Roma',
      status: 'closed',
    });
    expect(mapped.property).not.toHaveProperty('metadata');
  });

  it('clamps the preserved metadata dump to the scalar entries property.upsert accepts', () => {
    const metadata: Record<string, unknown> = { Recámaras: '3' };
    for (let index = 0; index < 15; index += 1) metadata[`extra_${index}`] = 'x';
    metadata.Extras = { tags: ['a'] };

    const mapped = csvSourceMapper({
      row_index: 2,
      target: 'property',
      values: { name: 'Casa Roma', kind: 'casa', metadata },
    }) as { property: { external: { metadata: Record<string, unknown> } } };

    const kept = Object.entries(mapped.property.external.metadata);
    expect(kept).toHaveLength(12);
    expect(kept[0]).toEqual(['Recámaras', '3']);
    expect(kept[11]).toEqual(['extra_10', 'x']);
  });

  it('serializes a non-scalar preserved cell as JSON text', () => {
    const mapped = csvSourceMapper({
      row_index: 3,
      target: 'property',
      values: { name: 'Casa Roma', kind: 'casa', metadata: { Extras: [1, 2] } },
    }) as { property: { external: { metadata: Record<string, unknown> } } };

    expect(mapped.property.external.metadata).toEqual({ Extras: '[1,2]' });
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
