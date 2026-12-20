import { LIMITS } from '@temari/contracts';
import { CommandError } from '../errors.ts';
import { sha256Hex } from '../identity.ts';

export type ParsedCsv = { headers: string[]; rows: Record<string, string>[] };

export const MAX_CSV_ROWS = LIMITS.csvRows;

/**
 * The template key for one header set: sha256 over the trimmed header names joined
 * with newlines after sorting. Deterministic across uploads — the same columns in a
 * different order (or with stray spaces) bind the same template, a renamed column does not.
 */
export function columnsHash(headers: string[]): string {
  return sha256Hex(headers.map((header) => header.trim()).sort().join('\n'));
}

/** The separators a spreadsheet app writes; tab is the TSV/paste case. */
export type CsvDelimiter = ',' | ';' | '\t';

/**
 * Pick the delimiter from the first non-empty line, ignoring separators inside
 * quotes. Spanish Excel exports ; and pasted tables tab; a tie or no candidate
 * stays comma.
 */
export function detectDelimiter(input: string): CsvDelimiter {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const counts: Record<CsvDelimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  let content = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        i += 1;
        content = true;
        continue;
      }
      quoted = !quoted;
      content = true;
      continue;
    }
    if (quoted) {
      content = true;
      continue;
    }
    if (char === '\r' || char === '\n') {
      if (content) break;
      continue;
    }
    if (char === ',' || char === ';' || char === '\t') counts[char] += 1;
    if (char.trim() !== '') content = true;
  }

  const best = (Object.keys(counts) as CsvDelimiter[]).reduce((winner, candidate) =>
    counts[candidate] > counts[winner] ? candidate : winner);
  return counts[best] > 0 ? best : ',';
}

/** Parse an RFC 4180 CSV into header names and row objects. */
export function parseCsv(input: string, delimiter: CsvDelimiter = detectDelimiter(input)): ParsedCsv {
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
    } else if (char === delimiter) {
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

  const rawHeaders = records[0];
  if (!rawHeaders || rawHeaders.every((header) => header === '')) {
    throw new Error('CSV has no header row');
  }
  // Any CSV is accepted: a repeated header is renamed (name, name_2) instead of refused.
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const header of rawHeaders) {
    if (!seen.has(header)) {
      seen.add(header);
      headers.push(header);
      continue;
    }
    let suffix = 2;
    while (seen.has(`${header}_${suffix}`)) suffix += 1;
    const renamed = `${header}_${suffix}`;
    seen.add(renamed);
    headers.push(renamed);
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
