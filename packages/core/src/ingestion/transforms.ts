import {
  CSV_TARGET_FIELDS,
  TRANSFORM_OP_META,
  type CsvFieldMapping,
  type CsvMapping,
  type CsvTarget,
  type CsvTransform,
  type CsvValueKind,
  type TransformOpName,
} from '@temari/contracts';

/** The jsonb root each kind keeps unmapped columns in; never a mapping target. */
export const PRESERVED_ROOT: Record<CsvTarget, string> = {
  lead: 'attributes',
  property: 'metadata',
};

export type MappedRow = {
  values: Record<string, unknown>;
  errors: string[];
  /** Only when `applyMapping` is asked to trace: one entry per mapped target. */
  trace?: Record<string, FieldTrace>;
};

export type FieldTrace = {
  source?: { columns: Array<{ column: string; value: string }>; resolved: unknown };
  steps?: Array<{ op: string; before: unknown; after: unknown }>;
};

export type TransformResult =
  | { value: unknown; error?: undefined }
  | { value?: undefined; error: string };

/** Every op is handled above; a new union member must fail here instead of returning undefined. */
function assertNever(op: never): never {
  throw new Error(`unknown transform op: ${String((op as { op?: string }).op)}`);
}

/** Whether `op` can run on a value of `prevOutput`; an `any` input takes everything. */
export function canChain(prevOutput: CsvValueKind, op: TransformOpName): boolean {
  const { input } = TRANSFORM_OP_META[op];
  return input === 'any' || input === prevOutput;
}

/** Fields whose transform chain reads a kind the previous op does not produce. */
export function invalidChains(mapping: CsvMapping): string[] {
  const errors: string[] = [];
  for (const field of mapping.fields) {
    // A raw CSV cell is text, so every chain starts there.
    let kind: CsvValueKind = 'text';
    for (const transform of field.transforms ?? []) {
      if (!canChain(kind, transform.op)) {
        errors.push(`${field.target}: ${transform.op} no puede leer ${kind}`);
      }
      kind = TRANSFORM_OP_META[transform.op].output;
    }
  }
  return errors;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) node[part] = {};
    node = node[part] as Record<string, unknown>;
  }
  node[parts.at(-1)!] = value;
}

/** Accepts ES "1.234,56" and EN "1,234.56"; a lone 3-digit group is grouping, not decimals. */
function parseNumber(text: string): TransformResult {
  const cleaned = text.replace(/[\s\u00a0$€£]/g, '');
  if (!cleaned) return { error: 'not a number' };

  const lastDot = cleaned.lastIndexOf('.');
  const lastComma = cleaned.lastIndexOf(',');
  let normalized = cleaned;
  if (lastDot >= 0 && lastComma >= 0) {
    const grouping = lastDot > lastComma ? ',' : '.';
    const decimal = grouping === ',' ? '.' : ',';
    normalized = cleaned.split(grouping).join('').replace(decimal, '.');
  } else if (lastComma >= 0) {
    normalized = /^\d{1,3}(,\d{3})+$/.test(cleaned)
      ? cleaned.replace(/,/g, '')
      : cleaned.replace(',', '.');
  } else if (lastDot >= 0) {
    normalized = /^\d{1,3}(\.\d{3})+$/.test(cleaned)
      ? cleaned.replace(/\./g, '')
      : cleaned;
  }

  const value = Number(normalized);
  return Number.isFinite(value) ? { value } : { error: `not a number: ${text}` };
}

function parseBool(text: string): TransformResult {
  const value = text.trim().toLowerCase();
  if (['true', '1', 'sí', 'si'].includes(value)) return { value: true };
  if (['false', '0', 'no'].includes(value)) return { value: false };
  return { error: `not a boolean: ${text}` };
}

function dateFromParts(year: number, month: number, day: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) return null;
  return date;
}

function parseDate(text: string, format?: string): TransformResult {
  const trimmed = text.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(trimmed);
  if (!format && iso) {
    const date = dateFromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return date ? { value: date.toISOString() } : { error: `invalid date: ${text}` };
  }

  const formats = format ? [format] : ['dd/mm/yyyy', 'dd-mm-yyyy', 'dd.mm.yyyy'];
  for (const candidate of formats) {
    const order: string[] = [];
    let pattern = '^';
    for (let index = 0; index < candidate.length;) {
      const four = candidate.slice(index, index + 4);
      const two = candidate.slice(index, index + 2);
      if (four === 'yyyy') { pattern += '(\\d{4})'; order.push('y'); index += 4; continue; }
      if (two === 'yy') { pattern += '(\\d{2})'; order.push('y'); index += 2; continue; }
      if (two === 'mm') { pattern += '(\\d{1,2})'; order.push('m'); index += 2; continue; }
      if (two === 'dd') { pattern += '(\\d{1,2})'; order.push('d'); index += 2; continue; }
      pattern += candidate[index]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      index += 1;
    }
    const match = new RegExp(`${pattern}$`).exec(trimmed);
    if (!match) continue;

    let year = 0;
    let month = 0;
    let day = 0;
    order.forEach((kind, position) => {
      const part = Number(match[position + 1]);
      if (kind === 'y') year = part < 100 ? 2000 + part : part;
      if (kind === 'm') month = part;
      if (kind === 'd') day = part;
    });
    const date = dateFromParts(year, month, day);
    if (date) return { value: date.toISOString() };
  }
  return { error: `invalid date: ${text}` };
}

export function applyTransform(
  transform: CsvTransform,
  value: unknown,
  row: Record<string, string> = {},
): TransformResult {
  const text = value === null || value === undefined ? '' : String(value);
  switch (transform.op) {
    case 'trim':
      return { value: text.trim() };
    case 'lower':
      return { value: text.toLowerCase() };
    case 'upper':
      return { value: text.toUpperCase() };
    case 'replace':
      return { value: text.split(transform.find).join(transform.replaceWith) };
    case 'concat':
      return {
        value: transform.from
          .map((column) => (row[column] ?? '').trim())
          .filter(Boolean)
          .join(transform.separator),
      };
    case 'split':
      return { value: text.split(transform.separator)[transform.index] ?? '' };
    case 'parse_number':
      return parseNumber(text);
    case 'parse_bool':
      return parseBool(text);
    case 'parse_date':
      return parseDate(text, transform.format);
    case 'enum_remap': {
      const key = text.trim();
      const mapped = transform.map[key] ?? transform.default;
      return mapped === undefined
        ? { error: `unmapped value: ${text}` }
        : { value: mapped };
    }
    default:
      return assertNever(transform);
  }
}

/**
 * The raw value a field reads before its transforms, per its source mode:
 * `single` the one column, `chain` the first non-empty one, `concat` the
 * non-empty ones joined with the separator.
 */
function resolveSource(row: Record<string, string>, field: CsvFieldMapping): string {
  if ((field.mode ?? 'single') === 'single') return row[field.columns[0]!] ?? '';
  const values = field.columns.map((column) => (row[column] ?? '').trim());
  if (field.mode === 'chain') return values.find((value) => value !== '') ?? '';
  return values.filter(Boolean).join(field.separator ?? ' ');
}

function applyField(
  row: Record<string, string>,
  field: CsvFieldMapping,
  trace?: FieldTrace,
): { value: unknown; error?: string } {
  const raw = resolveSource(row, field);
  const trimmed = raw.trim();
  if (trace) {
    trace.source = {
      columns: field.columns.map((column) => ({ column, value: row[column] ?? '' })),
      resolved: trimmed === '' ? null : raw,
    };
  }
  // nullIf is an explicit "no value" sentinel: it wins over the default.
  if ((field.nullIf ?? []).includes(trimmed)) return { value: null };

  const transforms = field.transforms ?? [];
  const empty = trimmed === '';
  // An empty cell with no default skips the transforms, unless one joins other columns.
  if (empty && field.default === undefined
    && !transforms.some((transform) => transform.op === 'concat')) {
    return { value: null };
  }

  let value: unknown = empty ? field.default ?? '' : raw;

  for (const transform of transforms) {
    const before = value;
    const result = applyTransform(transform, value, row);
    if (result.error !== undefined) return { value: null, error: result.error };
    value = result.value;
    trace?.steps?.push({ op: transform.op, before, after: value });
  }

  if (typeof value === 'string' && value.trim() === '') return { value: null };

  return { value };
}

/**
 * Columns no mapping reads are preserved verbatim in the kind's jsonb root, so
 * a wide CSV loses nothing. Only a whole-cell JSON object/array is parsed; any
 * other cell stays the raw string, and an empty cell is left out.
 */
export function preserveUnmapped(
  row: Record<string, string>,
  mapping: CsvMapping,
  _target: CsvTarget,
): Record<string, unknown> {
  const preserved: Record<string, unknown> = {};
  for (const header of unmappedHeaders(mapping, Object.keys(row))) {
    const text = (row[header] ?? '').trim();
    if (text === '') continue;
    let value: unknown = text;
    if (/^[[{]/.test(text)) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null) value = parsed;
      } catch {
        // Not JSON: keep the cell text as it came.
      }
    }
    preserved[header] = value;
  }
  return preserved;
}

/** Map one CSV row to the neutral values a target needs. A bad cell becomes null + an error. */
export function applyMapping(
  row: Record<string, string>,
  mapping: CsvMapping,
  target: CsvTarget,
  opts?: { trace?: boolean },
): MappedRow {
  const values: Record<string, unknown> = {};
  const errors: string[] = [];
  // Allocation-free unless tracing was asked for: a load must not pay for debug data.
  const trace: Record<string, FieldTrace> | undefined = opts?.trace ? {} : undefined;
  for (const field of mapping.fields) {
    const entry: FieldTrace | undefined = trace ? { steps: [] } : undefined;
    const result = applyField(row, field, entry);
    if (result.error !== undefined) errors.push(`${field.target}: ${result.error}`);
    setPath(values, field.target, result.value ?? null);
    if (trace && entry) {
      if (entry.steps?.length === 0) delete entry.steps;
      trace[field.target] = entry;
    }
  }

  const root = PRESERVED_ROOT[target];
  const preserved = preserveUnmapped(row, mapping, target);
  const explicit = values[root];
  if (Object.keys(preserved).length > 0) {
    // An explicitly mapped key under the same root still wins.
    values[root] = {
      ...preserved,
      ...(typeof explicit === 'object' && explicit !== null && !Array.isArray(explicit)
        ? explicit as Record<string, unknown>
        : {}),
    };
  }
  return trace ? { values, errors, trace } : { values, errors };
}

/** Mapping fields whose origin columns (any of them) are not in the header row. */
export function mappingColumnErrors(mapping: CsvMapping, headers: string[]): string[] {
  const known = new Set(headers);
  const errors: string[] = [];
  for (const field of mapping.fields) {
    for (const column of field.columns) {
      if (!known.has(column)) errors.push(`Unknown column: ${column}`);
    }
    for (const transform of field.transforms ?? []) {
      if (transform.op !== 'concat') continue;
      for (const column of transform.from) {
        if (!known.has(column)) errors.push(`Unknown column: ${column}`);
      }
    }
  }
  return [...new Set(errors)];
}

/** Header columns no mapping field reads. */
export function unmappedHeaders(mapping: CsvMapping, headers: string[]): string[] {
  const used = new Set<string>();
  for (const field of mapping.fields) {
    for (const column of field.columns) used.add(column);
    for (const transform of field.transforms ?? []) {
      if (transform.op === 'concat') for (const column of transform.from) used.add(column);
    }
  }
  return headers.filter((header) => !used.has(header));
}

/** Target paths the engine refuses: a typo must not silently drop a column. */
export function unknownTargets(mapping: CsvMapping, target: CsvTarget): string[] {
  const fields = CSV_TARGET_FIELDS[target];
  const allowed = new Set(fields.map((field) => field.path));
  const jsonRoots = fields.filter((field) => field.type === 'json').map((field) => field.path);
  return mapping.fields
    .map((field) => field.target)
    .filter((path) => !allowed.has(path)
      && !jsonRoots.some((root) => path.startsWith(`${root}.`) && path.length > root.length + 1));
}
