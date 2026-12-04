import { CommandError } from '../errors.ts';

export type ParsedCsv = { headers: string[]; rows: Record<string, string>[] };

export const MAX_CSV_ROWS = 5000;

/** Parse an RFC 4180 CSV into header names and row objects. */
export function parseCsv(input: string): ParsedCsv {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let touched = false;

  const checkRowLimit = () => {
    // records[0] is the header, so one more touched field means data row 5001.
    if (records.length - 1 >= MAX_CSV_ROWS) {
      throw new CommandError('invalid_input', `CSV exceeds ${MAX_CSV_ROWS} data rows`);
    }
  };
  const markTouched = () => {
    if (!touched) checkRowLimit();
    touched = true;
  };
  const pushRecord = () => {
    record.push(field);
    records.push(record);
    record = [];
    field = '';
    touched = false;
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      markTouched();
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      if (field.length > 0) throw new Error('unexpected quote in CSV field');
      quoted = true;
      markTouched();
    } else if (char === ',') {
      record.push(field);
      field = '';
      markTouched();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      if (touched) pushRecord();
    } else {
      field += char;
      markTouched();
    }
  }
  if (quoted) throw new Error('unterminated quoted CSV field');
  if (touched) pushRecord();

  const headers = records[0];
  if (!headers || headers.every((header) => header === '')) {
    throw new Error('CSV has no header row');
  }
  const seen = new Set<string>();
  for (const header of headers) {
    if (seen.has(header)) {
      throw new CommandError('invalid_input', `Duplicate CSV header: ${header}`);
    }
    seen.add(header);
  }

  const rows = records.slice(1).map((values) => {
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = values[index] ?? '';
    });
    return row;
  });
  return { headers, rows };
}
