import { z } from 'zod';
import { CsvTarget, csvMapping, csvTrace } from './csv.ts';

/** Extract status of one uploaded file: queued for a mapping, loading, or settled. */
export const CsvFileStatus = z.enum(['pending_mapping', 'loading', 'loaded', 'partial', 'failed']);
export type CsvFileStatus = z.infer<typeof CsvFileStatus>;

/** Per-row load state; only CSV rows carry one, other inbound records leave it null. */
export const CsvLoadState = z.enum(['pending', 'loaded', 'failed']);
export type CsvLoadState = z.infer<typeof CsvLoadState>;

/** The saved template bound to a column hash; returned on upload when the hash is known. */
export const csvSuggestedTemplate = z.object({
  template_id: z.uuid(),
  name: z.string(),
  mapping: csvMapping,
});
export type CsvSuggestedTemplate = z.infer<typeof csvSuggestedTemplate>;

const templateSelectionFields = {
  template_id: z.uuid().optional(),
  mapping: csvMapping.optional(),
};

const exactlyOneTemplate = <T extends { template_id?: string; mapping?: unknown }>(value: T) =>
  Number(value.template_id !== undefined) + Number(value.mapping !== undefined) === 1;
const templateSelectionMessage = { message: 'exactly one of template_id or mapping is required' };

/** Store every data row raw, tagged by category; auto-loads a proven template's hash. */
export const csvFileUpload = {
  name: 'csv_file.upload',
  input: z.object({
    name: z.string().trim().min(1).max(200),
    category: CsvTarget,
    csv: z.string().min(1).max(5_000_000),
  }),
  output: z.object({
    file_id: z.uuid(),
    row_count: z.number().int().min(0),
    columns_hash: z.string().length(64),
    suggested_template: csvSuggestedTemplate.nullable(),
  }),
} as const;

/** Re-tag a file; loaded rows stay, pending and failed rows are queued for the new category. */
export const csvFileRetag = {
  name: 'csv_file.retag',
  input: z.object({ file_id: z.uuid(), category: CsvTarget }),
  output: z.object({ file_id: z.uuid(), status: CsvFileStatus }),
} as const;

/** The approval step: attach a mapping to the file and start the async load. */
export const csvFileStart = {
  name: 'csv_file.start',
  input: z.object({ file_id: z.uuid(), ...templateSelectionFields })
    .refine(exactlyOneTemplate, templateSelectionMessage),
  output: z.object({ file_id: z.uuid(), status: CsvFileStatus }),
} as const;

/** Reset failed rows (or every non-loaded row) to pending and load them again. */
export const csvFileRetry = {
  name: 'csv_file.retry',
  input: z.object({
    file_id: z.uuid(),
    scope: z.enum(['failed', 'all']).default('failed'),
  }),
  output: z.object({ file_id: z.uuid(), status: CsvFileStatus }),
} as const;

/** Seeded, deterministic window over the file's rows. Reads only, never writes. */
export const csvTransformPreview = {
  name: 'csv.transform_preview',
  input: z.object({
    file_id: z.uuid(),
    ...templateSelectionFields,
    seed: z.number().int().min(0).max(4_294_967_295),
    offset: z.number().int().min(0).default(0),
    size: z.number().int().min(1).max(50).default(20),
    /** Adds the per-field source and per-op trail to every sampled row. */
    trace: z.boolean().optional(),
  }).refine(exactlyOneTemplate, templateSelectionMessage),
  output: z.object({
    total: z.number().int().min(0),
    rows: z.array(z.object({
      row_index: z.number().int().min(1),
      values: z.record(z.string(), z.unknown()),
      errors: z.array(z.string()),
      trace: csvTrace.optional(),
    })),
    unmapped: z.array(z.string()),
    column_errors: z.array(z.string()),
  }),
} as const;

/** Worker-only: recompute a file's row counters, settle its status and mark the template proven. */
export const csvFileSettle = {
  name: 'csv_file.settle',
  input: z.object({ file_id: z.uuid() }),
  output: z.object({
    status: CsvFileStatus,
    loaded_count: z.number().int().min(0),
    failed_count: z.number().int().min(0),
  }),
} as const;
