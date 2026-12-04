import { describe, expect, it } from 'vitest';
import { csvMapper } from './mapper.ts';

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
    })).toThrow('no phone or email');
  });
});
