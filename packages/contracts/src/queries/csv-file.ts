import { z } from 'zod';
import { CsvTarget, csvMapping } from '../commands/csv.ts';
import { CsvFileStatus, CsvDuplicateStrategy, CsvLoadState, CsvTestState, csvFileTestSummary } from '../commands/csv-file.ts';

export const csvFileFields = z.object({
  id: z.uuid(),
  name: z.string(),
  category: CsvTarget,
  columns_hash: z.string(),
  row_count: z.number().int().min(0),
  /** Rows the upload skipped as already stored on the connection. */
  duplicate_count: z.number().int().min(0),
  status: CsvFileStatus,
  /** What the load does when a row's contact already belongs to a lead. */
  duplicate_strategy: CsvDuplicateStrategy,
  loaded_count: z.number().int().min(0),
  failed_count: z.number().int().min(0),
  /** The mapping the file was tested with; null until `csv_file.test` stores one. */
  mapping: csvMapping.nullable(),
  test_state: CsvTestState,
  test_summary: csvFileTestSummary.nullable(),
  test_run_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export const csvFileList = {
  name: 'csv_file.list',
  description: 'Call to find uploaded CSV files by status before loading or inspecting one. Most recently updated first; the saved mapping and test summary are included when a test ran.',
  input: z.object({ status: CsvFileStatus.optional() }),
  output: z.object({ items: z.array(csvFileFields) }),
} as const;

/** One file plus its rows, optionally filtered by load state and paged by row id. */
export const csvFileGet = {
  name: 'csv_file.get',
  description: 'Call to inspect one CSV file and its inbound records. Filter rows by load state and page by row id; raw row payloads are not returned.',
  input: z.object({
    file_id: z.uuid(),
    state: CsvLoadState.optional(),
    cursor: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  output: z.object({
    file: csvFileFields,
    rows: z.array(z.object({
      row_index: z.number().int().min(1),
      load_state: CsvLoadState.nullable(),
      load_errors: z.array(z.string()),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
