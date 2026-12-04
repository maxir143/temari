import { describe, expect, it } from 'vitest';
import { MAX_CSV_ROWS, parseCsv } from './csv-parse.ts';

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

  it(`allows ${MAX_CSV_ROWS} data rows and rejects ${MAX_CSV_ROWS + 1}`, () => {
    const rows = Array.from({ length: MAX_CSV_ROWS }, (_, i) => `lead${i}@example.com`);
    expect(parseCsv(`email\n${rows.join('\n')}`).rows).toHaveLength(MAX_CSV_ROWS);

    expect(() => parseCsv(`email\n${[...rows, 'extra@example.com'].join('\n')}`))
      .toThrow(`${MAX_CSV_ROWS} data rows`);
  });

  it('rejects duplicate header names with invalid_input naming the header', () => {
    try {
      parseCsv('name,email,name\nMarta,one@example.com,Adan\n');
      throw new Error('expected duplicate header to throw');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'invalid_input',
        message: 'Duplicate CSV header: name',
      });
    }
  });

  it(`throws invalid_input as soon as data row ${MAX_CSV_ROWS + 1} starts`, () => {
    const rows = Array.from({ length: MAX_CSV_ROWS }, (_, i) => `lead${i}@example.com`);
    // The malformed field after the limit must never be parsed.
    try {
      parseCsv(`email\n${rows.join('\n')}\n"unterminated`);
      throw new Error('expected row limit to throw');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'invalid_input',
        message: `CSV exceeds ${MAX_CSV_ROWS} data rows`,
      });
    }
  });

  it('rejects a headerless file and an unterminated quote', () => {
    expect(() => parseCsv('')).toThrow('no header row');
    expect(() => parseCsv(`name,email\n"${NAME},${EMAIL}`)).toThrow('unterminated');
  });
});
