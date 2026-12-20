import { z } from 'zod';
import { LIMITS } from '../limits.ts';
import { CsvTarget, csvMapping, csvTrace } from './csv.ts';

/** Extract status of one uploaded file: queued for a mapping, loading, or settled. */
export const CsvFileStatus = z.enum(['pending_mapping', 'loading', 'loaded', 'partial', 'failed']);
export type CsvFileStatus = z.infer<typeof CsvFileStatus>;

/** Per-row load state; only CSV rows carry one, other inbound records leave it null. */
export const CsvLoadState = z.enum(['pending', 'loaded', 'failed']);
export type CsvLoadState = z.infer<typeof CsvLoadState>;

/** Whether the file's mapping has survived the mandatory pre-load test. */
export const CsvTestState = z.enum(['untested', 'passed', 'failed']);
export type CsvTestState = z.infer<typeof CsvTestState>;

/** Delimiter of a non-comma export; detection picks one when the upload omits it. */
export const CsvDelimiter = z.enum([',', ';', '\t']);
export type CsvDelimiter = z.infer<typeof CsvDelimiter>;

/** What a load does when a row's phone or email already belongs to a lead. */
export const CsvDuplicateStrategy = z.enum(['append', 'fill_blanks', 'overwrite']);
export type CsvDuplicateStrategy = z.infer<typeof CsvDuplicateStrategy>;

/**
 * A template offered on upload: the hash-bound saved one (`template_id` set, may
 * already be `proven`) or one built on the fly from header synonyms (`template_id` null).
 */
export const csvSuggestedTemplate = z.object({
  template_id: z.uuid().nullable(),
  name: z.string(),
  mapping: csvMapping,
  proven: z.boolean(),
});
export type CsvSuggestedTemplate = z.infer<typeof csvSuggestedTemplate>;

/** What the pre-load test found; stored on the file and returned by `csv_file.test`. */
export const csvFileTestSummary = z.object({
  tested: z.number().int().min(0),
  error_rows: z.array(z.object({
    row_index: z.number().int().min(1),
    errors: z.array(z.string()),
  })),
  /** Rows the mapping filled with a non-empty value, per target path. */
  column_summary: z.array(z.object({
    target: z.string(),
    count: z.number().int().min(0),
  })),
  /** Contact collisions the load would hit; a warning, never a failure. Capped at 50 each. */
  duplicates: z.object({
    in_file: z.array(z.object({
      row_index: z.number().int().min(1),
      other_row_index: z.number().int().min(1),
    })),
    existing: z.array(z.object({
      row_index: z.number().int().min(1),
      lead_count: z.number().int().min(0),
    })),
  }),
});
export type CsvFileTestSummary = z.infer<typeof csvFileTestSummary>;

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
  description: 'Call to start a CSV import of leads or properties: send the raw file text (up to 5,000,000 characters). Stores the rows and auto-loads only when a proven template fits and a test of the first rows passes; otherwise call csv_file.test next.',
  input: z.object({
    name: z.string().trim().min(1).max(200),
    category: CsvTarget,
    csv: z.string().min(1).max(LIMITS.csvChars),
    delimiter: CsvDelimiter.optional(),
    duplicate_strategy: CsvDuplicateStrategy.default('append'),
  }),
  output: z.object({
    file_id: z.uuid(),
    /** Rows actually stored; a re-upload of known rows stores none. */
    row_count: z.number().int().min(0),
    /** Parsed rows skipped because the connection already had them. */
    duplicate_count: z.number().int().min(0),
    columns_hash: z.string().length(64),
    suggested_template: csvSuggestedTemplate.nullable(),
  }),
} as const;

/** Re-tag a file; loaded rows stay, pending and failed rows are queued for the new category. */
export const csvFileRetag = {
  name: 'csv_file.retag',
  description: 'Call to reload an uploaded CSV under another category (lead or property). Loaded rows stay; pending and failed rows reset to pending and auto-load only if a proven template for the new category passes.',
  input: z.object({ file_id: z.uuid(), category: CsvTarget }),
  output: z.object({ file_id: z.uuid(), status: CsvFileStatus }),
} as const;

/**
 * The mandatory gate: map up to 100 seeded rows through the full pipeline and store
 * the verdict on the file. Writes no inbound record.
 */
export const csvFileTest = {
  name: 'csv_file.test',
  description: 'Call before loading a CSV to preview the mapping on up to 100 seeded rows and store the verdict on the file. Writes no rows; the mapping is locked while the file is loading.',
  input: z.object({
    file_id: z.uuid(),
    mapping: csvMapping,
    seed: z.number().int().min(0).max(4_294_967_295).default(0),
  }),
  output: csvFileTestSummary.extend({ passed: z.boolean() }),
} as const;

/** The approval step: load the file with the mapping its passed test stored. */
export const csvFileStart = {
  name: 'csv_file.start',
  description: 'Call after csv_file.test passes to load the file with that exact tested mapping. Rejected until the test passes; also saves the mapping as a reusable template for the header set.',
  input: z.object({ file_id: z.uuid() }),
  output: z.object({ file_id: z.uuid(), status: CsvFileStatus }),
} as const;

/** Pick what a load does with rows whose contact already belongs to a lead. */
export const csvFileSetStrategy = {
  name: 'csv_file.set_strategy',
  description: 'Call while a file is still pending_mapping to choose what happens when a row\'s phone or email already belongs to a lead: append, fill_blanks or overwrite. Rejected unless the file is still pending a mapping.',
  input: z.object({ file_id: z.uuid(), duplicate_strategy: CsvDuplicateStrategy }),
  output: z.object({ file_id: z.uuid(), duplicate_strategy: CsvDuplicateStrategy }),
} as const;

/** Reset failed rows (or every non-loaded row) to pending and load them again. */
export const csvFileRetry = {
  name: 'csv_file.retry',
  description: 'Call to re-load rows of an approved CSV after failures or interruptions. scope "failed" resets only failed rows and "all" resets every row not yet loaded; the approved mapping is reused.',
  input: z.object({
    file_id: z.uuid(),
    scope: z.enum(['failed', 'all']).default('failed'),
  }),
  output: z.object({ file_id: z.uuid(), status: CsvFileStatus }),
} as const;

/** Seeded, deterministic window over the file's rows. Reads only, never writes. */
export const csvTransformPreview = {
  name: 'csv.transform_preview',
  description: "Call to preview how a mapping or saved template transforms a deterministic seeded slice of a CSV's stored rows. Reads only, never loads; exactly one of template_id or mapping is required.",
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
  description: 'Worker-only: recounts a file\'s loaded and failed rows, settles its status and marks the matching template proven once at least one row loaded. Re-emits the load event only while the file is loading and rows remain pending.',
  input: z.object({ file_id: z.uuid() }),
  output: z.object({
    status: CsvFileStatus,
    loaded_count: z.number().int().min(0),
    failed_count: z.number().int().min(0),
  }),
} as const;
