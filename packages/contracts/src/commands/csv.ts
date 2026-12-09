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
]);
export type CsvTransform = z.infer<typeof csvTransform>;

/** How the origin columns become one value before the transforms run. */
export const csvSourceMode = z.enum(['single', 'chain', 'concat']);
export type CsvSourceMode = z.infer<typeof csvSourceMode>;

/**
 * `single` reads one column; `chain` the first non-empty column in order;
 * `concat` joins the non-empty columns with `separator`.
 */
export const csvFieldMapping = z.object({
  /** Dotted target path, one of `CSV_TARGET_FIELDS[target]`. */
  target: z.string().trim().min(1).max(120),
  /** Origin header names, in priority order; stays flat. */
  columns: z.array(z.string().trim().min(1).max(120)).min(1).max(5),
  mode: csvSourceMode.default('single'),
  separator: z.string().max(10).optional(),
  transforms: z.array(csvTransform).max(10).optional(),
  default: z.string().max(500).optional(),
  nullIf: z.array(z.string().max(100)).min(1).max(20).optional(),
}).superRefine((value, ctx) => {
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
 * The jsonb roots (`attributes`, `metadata`, `location_labels`) are never
 * mapped: unmapped columns are fed into them automatically by the engine.
 */
export const CSV_TARGET_FIELDS: Record<CsvTarget, CsvTargetField[]> = {
  lead: [
    { path: 'name', label: 'Nombre', type: 'string' },
    { path: 'source_ref', label: 'Referencia de origen', type: 'string' },
    { path: 'contacts.phone', label: 'Teléfono', type: 'string' },
    { path: 'contacts.email', label: 'Correo', type: 'string' },
    { path: 'consent.marketing', label: 'Consentimiento marketing', type: 'boolean' },
    { path: 'consent.whatsapp', label: 'Consentimiento WhatsApp', type: 'boolean' },
  ],
  property: [
    { path: 'external.external_id', label: 'ID externo', type: 'string' },
    { path: 'kind', label: 'Tipo', type: 'string' },
    { path: 'subtype', label: 'Subtipo', type: 'string' },
    { path: 'name', label: 'Nombre', type: 'string' },
    { path: 'status', label: 'Estado', type: 'string' },
    { path: 'latitude', label: 'Latitud', type: 'number' },
    { path: 'longitude', label: 'Longitud', type: 'number' },
    { path: 'operations.sale.price', label: 'Precio venta', type: 'number' },
    { path: 'operations.sale.currency', label: 'Moneda venta', type: 'string' },
    { path: 'operations.rental.price', label: 'Precio renta', type: 'number' },
    { path: 'operations.rental.currency', label: 'Moneda renta', type: 'string' },
  ],
};

const csvSource = z.object({
  target: CsvTarget,
  csv: z.string().min(1).max(5_000_000),
  mapping: csvMapping,
});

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

/** Dry run: parse and map without writing anything. */
export const csvPreview = {
  name: 'csv.preview',
  input: csvSource.extend({ trace: z.boolean().optional() }),
  output: z.object({
    headers: z.array(z.string()),
    row_count: z.number().int().min(0),
    sample: z.array(z.object({
      row: z.number().int().min(1),
      values: z.record(z.string(), z.unknown()),
      errors: z.array(z.string()),
      trace: csvTrace.optional(),
    })),
    column_errors: z.array(z.string()),
    unmapped: z.array(z.string()),
  }),
} as const;

/** Parse, map every row, and hand neutral values to the worker for load. */
export const csvImport = {
  name: 'csv.import',
  input: csvSource,
  output: z.object({
    imported: z.number().int().min(0),
    skipped: z.number().int().min(0),
  }),
} as const;

/**
 * Upsert by id when given, else by (account, target, columns_hash) when one is given,
 * else by (account, target, name). `proven` is system-set from a finished load.
 */
export const csvMappingSave = {
  name: 'csv_mapping.save',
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
  input: z.object({ mapping_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;
