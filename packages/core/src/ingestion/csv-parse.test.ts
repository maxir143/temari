import { describe, expect, it } from 'vitest';
import { detectDelimiter, parseCsv } from './csv-parse.ts';

const NAME = 'Marta Escobar Griego';
const EMAIL = 'Yamileth.CarreroCarreon@nearbpo.com';

describe('parseCsv', () => {
  it('strips a BOM, accepts CRLF and parses quoted commas and escaped quotes', () => {
    const csv = `\uFEFFname,email\r\n"${NAME}, extra","correo ""casa"" ${EMAIL}"\r\n`;

    expect(parseCsv(csv)).toEqual({
      headers: ['name', 'email'],
      rows: [{ name: `${NAME}, extra`, email: `correo "casa" ${EMAIL}` }],
    });
  });

  it('accepts LF, keeps newlines inside quotes and does not add a row for the last newline', () => {
    const csv = `name,note\n${NAME},"line one\nline two"\n`;

    expect(parseCsv(csv).rows).toEqual([
      { name: NAME, note: 'line one\nline two' },
    ]);
  });

  it('keeps an empty quoted field and skips blank lines', () => {
    const csv = `name,email\n"",${EMAIL}\n\n${NAME},${EMAIL}\n`;

    expect(parseCsv(csv).rows).toEqual([
      { name: '', email: EMAIL },
      { name: NAME, email: EMAIL },
    ]);
  });

  it('fills missing trailing columns with empty strings', () => {
    expect(parseCsv('name,email,phone\nMarta,marta@example.com\n').rows).toEqual([
      { name: 'Marta', email: 'marta@example.com', phone: '' },
    ]);
  });

  it('fills a missing middle column and ignores surplus columns', () => {
    expect(parseCsv('name,email,phone\nMarta,,5297513644,extra\n').rows).toEqual([
      { name: 'Marta', email: '', phone: '5297513644' },
    ]);
  });

  it('allows 5000 data rows and rejects 5001', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => `lead${i}@example.com`);
    expect(parseCsv(`email\n${rows.join('\n')}`).rows).toHaveLength(5000);

    try {
      parseCsv(`email\n${[...rows, 'extra@example.com'].join('\n')}`);
      throw new Error('expected row limit to throw');
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_input' });
    }
  });

  it('renames duplicate header names instead of refusing the file', () => {
    const parsed = parseCsv('name,email,name,name_2\nMarta,one@example.com,Adan,Ana\n');
    expect(parsed.headers).toEqual(['name', 'email', 'name_2', 'name_2_2']);
    expect(parsed.rows[0]).toEqual({
      name: 'Marta',
      email: 'one@example.com',
      name_2: 'Adan',
      name_2_2: 'Ana',
    });
  });

  it('throws invalid_input as soon as data row 5001 starts', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => `lead${i}@example.com`);
    // The malformed field after the limit must never be parsed.
    try {
      parseCsv(`email\n${rows.join('\n')}\n"unterminated`);
      throw new Error('expected row limit to throw');
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_input' });
    }
  });

  it('rejects a headerless file and an unterminated quote', () => {
    expect(() => parseCsv('')).toThrow('no header row');
    expect(() => parseCsv(`name,email\n"${NAME},${EMAIL}`)).toThrow('unterminated');
  });
});

describe('detectDelimiter', () => {
  it('picks the separator the header line uses', () => {
    expect(detectDelimiter('name;email;phone\nMarta;marta@example.com;5297513644\n')).toBe(';');
    expect(detectDelimiter('name,email,phone\nMarta,marta@example.com,5297513644\n')).toBe(',');
    expect(detectDelimiter('name\temail\tphone\nMarta\tmarta@example.com\t5297513644\n')).toBe('\t');
  });

  it('ignores separators inside quoted sections and a BOM', () => {
    expect(detectDelimiter('\uFEFF\"Polanco, CDMX\";\"Casa, Roma\"\n')).toBe(';');
    expect(detectDelimiter('\"a;b\",c\n')).toBe(',');
    expect(detectDelimiter('a\t"b,c"\n')).toBe('\t');
  });

  it('falls back to comma on a tie, an empty first line or a single column', () => {
    expect(detectDelimiter('a,b;c\n')).toBe(',');
    expect(detectDelimiter('\n\nname;email\nMarta;marta@example.com\n')).toBe(';');
    expect(detectDelimiter('name\nMarta\n')).toBe(',');
    expect(detectDelimiter('')).toBe(',');
  });

  it('parses a semicolon file with quoted fields through parseCsv', () => {
    const parsed = parseCsv('name;price\n"Casa, Roma";"1.234,56"\n');

    expect(parsed).toEqual({
      headers: ['name', 'price'],
      rows: [{ name: 'Casa, Roma', price: '1.234,56' }],
    });
  });

  it('honours an explicit delimiter over the detected one', () => {
    const parsed = parseCsv('name;price\nCasa;100\n', ';');

    expect(parsed.rows).toEqual([{ name: 'Casa', price: '100' }]);
  });
});
