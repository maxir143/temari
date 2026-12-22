import { z } from 'zod';

/** What a CSV import produces: a lead or a property. */
export const CsvTarget = z.enum(['lead', 'property']);
export type CsvTarget = z.infer<typeof CsvTarget>;

/**
 * Declarative cell transforms. One op per object, args at the top level.
 * `concat` reads other columns; every other op reads the current cell.
 */
export const csvTransform = z.discriminatedUnion('op', [
  z.object({ op: z.literal('trim') }),
  z.object({ op: z.literal('lower') }),
  z.object({ op: z.literal('upper') }),
  z.object({ op: z.literal('parse_number') }),
  z.object({ op: z.literal('parse_date'), format: z.string().min(1).max(24).optional() }),
  z.object({ op: z.literal('parse_bool') }),
  z.object({
    op: z.literal('concat'),
    separator: z.string().max(10).default(' '),
    from: z.array(z.string().max(120)).min(1).max(10),
  }),
  z.object({
    op: z.literal('split'),
    separator: z.string().min(1).max(10),
    index: z.number().int().min(0).max(50),
  }),
  z.object({
    op: z.literal('replace'),
    find: z.string().min(1).max(120),
    replaceWith: z.string().max(120).default(''),
  }),
  z.object({
    op: z.literal('enum_remap'),
    map: z.record(z.string().max(120), z.string().max(500)),
    default: z.string().max(500).optional(),
  }),
  z.object({ op: z.literal('default'), value: z.string().min(1).max(500) }),
  z.object({
    op: z.literal('empty_if'),
    values: z.array(z.string().min(1).max(100)).min(1).max(20),
  }),
]);
export type CsvTransform = z.infer<typeof csvTransform>;

/** What a value kind is, for chaining an op after another op's result. */
export type CsvValueKind = 'text' | 'number' | 'date' | 'boolean';

/** The kind an op accepts; `any` means it ignores the incoming value (`concat` reads other columns). */
export type CsvTransformInput = CsvValueKind | 'any';

export type TransformOpName = CsvTransform['op'];

/**
 * One entry per op: the kind it reads and writes, its Spanish label and a real
 * example. The panel renders the picker from this, and a core test runs every
 * example through the engine, so an op without a working example cannot ship.
 */
export type CsvTransformMeta = {
  input: CsvTransformInput;
  output: CsvValueKind;
  label: string;
  example: {
    value: string;
    /** Extra op props, e.g. `format` or `separator`. */
    args?: Record<string, unknown>;
    /** Row for an op that reads other columns (`concat`). */
    row?: Record<string, string>;
    out: unknown;
  };
  /** The op fills an empty cell itself, so the chain runs even when the cell is empty. */
  runsOnEmpty?: true;
};

export const TRANSFORM_OP_META: Record<TransformOpName, CsvTransformMeta> = {
  trim: {
    input: 'text',
    output: 'text',
    label: 'Quitar espacios',
    example: { value: '  Casa Roma  ', out: 'Casa Roma' },
  },
  lower: {
    input: 'text',
    output: 'text',
    label: 'Minúsculas',
    example: { value: 'Polanco, CDMX', out: 'polanco, cdmx' },
  },
  upper: {
    input: 'text',
    output: 'text',
    label: 'Mayúsculas',
    example: { value: 'sí', out: 'SÍ' },
  },
  parse_number: {
    input: 'text',
    output: 'number',
    label: 'Número',
    example: { value: '1.234,56', out: 1234.56 },
  },
  parse_date: {
    input: 'text',
    output: 'date',
    label: 'Fecha',
    example: { value: '31/12/2026', args: { format: 'dd/mm/yyyy' }, out: '2026-12-31T00:00:00.000Z' },
  },
  parse_bool: {
    input: 'text',
    output: 'boolean',
    label: 'Sí o no',
    example: { value: 'sí', out: true },
  },
  concat: {
    input: 'any',
    output: 'text',
    label: 'Unir columnas',
    example: {
      value: '',
      args: { separator: ' ', from: ['Nombre', 'Apellido'] },
      row: { Nombre: 'Ana', Apellido: 'Ruiz' },
      out: 'Ana Ruiz',
    },
  },
  split: {
    input: 'text',
    output: 'text',
    label: 'Partir texto',
    example: { value: 'Polanco, CDMX', args: { separator: ', ', index: 1 }, out: 'CDMX' },
  },
  replace: {
    input: 'text',
    output: 'text',
    label: 'Reemplazar',
    example: { value: 'MX-01', args: { find: 'MX-', replaceWith: '' }, out: '01' },
  },
  enum_remap: {
    input: 'text',
    output: 'text',
    label: 'Equivalencia',
    example: {
      value: 'Vendido',
      args: { map: { Vendido: 'inactive', Disponible: 'active' } },
      out: 'inactive',
    },
  },
  default: {
    input: 'any',
    output: 'text',
    label: 'Valor por defecto',
    runsOnEmpty: true,
    example: { value: '', args: { value: 'Casa' }, out: 'Casa' },
  },
  empty_if: {
    input: 'text',
    output: 'text',
    label: 'Vacío si',
    example: { value: 'N/A', args: { values: ['-', 'N/A'] }, out: '' },
  },
};

/** How the origin value is resolved before the transforms run. */
export const csvSourceMode = z.enum(['single', 'chain', 'concat', 'constant']);
export type CsvSourceMode = z.infer<typeof csvSourceMode>;

/** The separators a `concat` mapping may use; `''` joins with nothing. */
export const csvSeparator = z.enum([' ', ',', ';', '-', '|', '']);
export type CsvSeparator = z.infer<typeof csvSeparator>;

/** Picker entries for `csvFieldMapping.separator`; the label shows the raw character. */
export const CSV_SEPARATOR_OPTIONS: { value: CsvSeparator; label: string }[] = [
  { value: ' ', label: 'Espacio (espacio)' },
  { value: ',', label: 'Coma (,)' },
  { value: ';', label: 'Punto y coma (;)' },
  { value: '-', label: 'Guion (-)' },
  { value: '|', label: 'Barra (|)' },
  { value: '', label: 'Sin separador' },
];

/**
 * `single` reads one column; `chain` the first non-empty column in order;
 * `concat` joins the non-empty columns with `separator`; `constant` ignores
 * columns and uses `value` on every row.
 */
export const csvFieldMapping = z.object({
  /** Dotted target path, one of `CSV_TARGET_FIELDS[target]`. */
  target: z.string().trim().min(1).max(120),
  /** Origin header names, in priority order; stays flat. Empty only in `constant` mode. */
  columns: z.array(z.string().trim().min(1).max(120)).max(5),
  mode: csvSourceMode.default('single'),
  /** Constant value applied to every row, with no origin column. */
  value: z.string().min(1).max(500).optional(),
  separator: csvSeparator.optional(),
  transforms: z.array(csvTransform).max(10).optional(),
}).superRefine((value, ctx) => {
  if (value.mode === 'constant') {
    if (value.columns.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['columns'], message: 'constant mode takes no columns' });
    }
    if (value.value === undefined) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'constant mode needs a value' });
    }
    return;
  }
  if (value.columns.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['columns'], message: 'at least one column is required' });
  }
  if (value.value !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'value is only allowed in constant mode' });
  }
  if (value.mode === 'single' && value.columns.length !== 1) {
    ctx.addIssue({ code: 'custom', path: ['columns'], message: 'single mode takes exactly one column' });
  }
  if (value.mode === 'concat') {
    if (value.columns.length < 2) {
      ctx.addIssue({ code: 'custom', path: ['columns'], message: 'concat mode needs at least two columns' });
    }
    if (value.separator === undefined) {
      ctx.addIssue({ code: 'custom', path: ['separator'], message: 'concat mode needs a separator' });
    }
  }
});
export type CsvFieldMapping = z.infer<typeof csvFieldMapping>;

export const csvMapping = z.object({
  fields: z.array(csvFieldMapping).min(1).max(200),
}).refine(
  (value) => new Set(value.fields.map((field) => field.target)).size === value.fields.length,
  { message: 'mapping targets must be unique', path: ['fields'] },
);
export type CsvMapping = z.infer<typeof csvMapping>;

export type CsvTargetField = {
  path: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'json';
};

/**
 * The fields a mapping may target, per kind. Derived from `lead.ingest` /
 * `property.upsert`; the panel builds one row per entry from this list.
 * The jsonb roots (`attributes`, `metadata`) are never mapped: a column with
 * no target is dropped, never stored.
 */
export const CSV_TARGET_FIELDS: Record<CsvTarget, CsvTargetField[]> = {
  lead: [
    { path: 'name', label: 'Nombre', type: 'string' },
    { path: 'ref_id', label: 'ID externo', type: 'string' },
    { path: 'contacts.phone', label: 'Teléfono', type: 'string' },
    { path: 'contacts.email', label: 'Correo', type: 'string' },
  ],
  property: [
    { path: 'ref_id', label: 'ID externo', type: 'string' },
    { path: 'kind', label: 'Tipo', type: 'string' },
    { path: 'subtype', label: 'Subtipo', type: 'string' },
    { path: 'use', label: 'Uso', type: 'string' },
    { path: 'name', label: 'Nombre', type: 'string' },
    { path: 'description', label: 'Descripción', type: 'string' },
    { path: 'active', label: 'Activa', type: 'boolean' },
    { path: 'location.latitude', label: 'Latitud', type: 'number' },
    { path: 'location.longitude', label: 'Longitud', type: 'number' },
    { path: 'location.address', label: 'Dirección', type: 'string' },
    { path: 'location.address_private', label: 'Dirección privada', type: 'boolean' },
    { path: 'location.state', label: 'Estado', type: 'string' },
    { path: 'location.city', label: 'Ciudad', type: 'string' },
    { path: 'location.neighborhood', label: 'Colonia o barrio', type: 'string' },
    { path: 'financials.sale.price', label: 'Precio venta', type: 'number' },
    { path: 'financials.sale.currency', label: 'Moneda venta', type: 'string' },
    { path: 'financials.rental.price', label: 'Precio renta', type: 'number' },
    { path: 'financials.rental.currency', label: 'Moneda renta', type: 'string' },
    { path: 'financials.maintenance_fee.amount', label: 'Cuota de mantenimiento', type: 'number' },
    { path: 'financials.maintenance_fee.currency', label: 'Moneda mantenimiento', type: 'string' },
    { path: 'specs.bedrooms', label: 'Recámaras', type: 'number' },
    { path: 'specs.bathrooms', label: 'Baños', type: 'number' },
    { path: 'specs.half_bathrooms', label: 'Medios baños', type: 'number' },
    { path: 'specs.parking_spaces', label: 'Estacionamientos', type: 'number' },
    { path: 'specs.built_area', label: 'Superficie construida (m²)', type: 'number' },
    { path: 'specs.lot_area', label: 'Superficie del terreno (m²)', type: 'number' },
    { path: 'specs.year_built', label: 'Año de construcción', type: 'number' },
  ],
};

/**
 * Targets a tested mapping must cover for a file to load: at least one of
 * `anyOf` has to be mapped. `csv_file.test` reports the missing ones.
 */
export const CSV_REQUIRED_GROUPS: {
  target: CsvTarget;
  anyOf: string[];
  message: string;
}[] = [
  { target: 'lead', anyOf: ['contacts.phone', 'contacts.email'], message: 'Se necesita teléfono o correo' },
  { target: 'property', anyOf: ['name'], message: 'El título es requerido' },
  { target: 'property', anyOf: ['kind'], message: 'El tipo de propiedad es requerido' },
];

/** Where one target's value came from, and what each transform op did to it. */
export const csvFieldTrace = z.object({
  source: z.object({
    columns: z.array(z.object({ column: z.string(), value: z.string() })),
    resolved: z.unknown(),
  }).optional(),
  steps: z.array(z.object({
    op: z.string(),
    before: z.unknown(),
    after: z.unknown(),
  })).optional(),
});
export type CsvFieldTrace = z.infer<typeof csvFieldTrace>;

export const csvTrace = z.record(z.string(), csvFieldTrace);
export type CsvTrace = z.infer<typeof csvTrace>;

/**
 * Upsert by id when given, else by (account, target, columns_hash) when one is given,
 * else by (account, target, name). `proven` is system-set from a finished load.
 */
export const csvMappingSave = {
  name: 'csv_mapping.save',
  description: 'Call to define how CSV columns fill lead or property fields. Without an id it upserts by name, or by columns_hash when one is given.',
  input: z.object({
    mapping_id: z.uuid().optional(),
    target: CsvTarget,
    name: z.string().trim().min(1).max(120),
    mapping: csvMapping,
    /** Binds the template to one CSV header set; see `columnsHash` in core. */
    columns_hash: z.string().length(64).optional(),
  }),
  output: z.object({ mapping_id: z.uuid() }),
} as const;

export const csvMappingDelete = {
  name: 'csv_mapping.delete',
  description: 'Call to drop a CSV template that is no longer used. Already loaded rows are untouched.',
  input: z.object({ mapping_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;
