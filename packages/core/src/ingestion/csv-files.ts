import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { csvFiles, csvMappings, inboundRecords } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

export type CsvFileRow = typeof csvFiles.$inferSelect;
export type CsvTemplateRow = typeof csvMappings.$inferSelect;
export type CsvRowRecord = typeof inboundRecords.$inferSelect;

/** Rows per worker pass: a big file drains over several runs instead of one long one. */
export const CSV_LOAD_BATCH = 500;

export type CsvFileWork = {
  file: CsvFileRow;
  template: CsvTemplateRow | null;
  rows: CsvRowRecord[];
};

/**
 * One worker pass over a file: the file, the template bound to its column hash and
 * a bounded batch of its pending rows, read under the tenant scope.
 */
export async function loadCsvFileWork(
  db: Db,
  accountId: string,
  fileId: string,
  limit = CSV_LOAD_BATCH,
): Promise<CsvFileWork | null> {
  return withAccount(db, accountId, async (tx) => {
    const [file] = await tx
      .select()
      .from(csvFiles)
      .where(and(eq(csvFiles.id, fileId), eq(csvFiles.accountId, accountId)))
      .limit(1);
    if (!file) return null;

    const [template] = await tx
      .select()
      .from(csvMappings)
      .where(and(
        eq(csvMappings.accountId, accountId),
        eq(csvMappings.target, file.category),
        eq(csvMappings.columnsHash, file.columnsHash),
      ))
      .limit(1);

    const rows = await tx
      .select()
      .from(inboundRecords)
      .where(and(
        eq(inboundRecords.accountId, accountId),
        eq(inboundRecords.csvFileId, fileId),
        eq(inboundRecords.loadState, 'pending'),
      ))
      .orderBy(asc(inboundRecords.id))
      .limit(limit);

    return { file, template: template ?? null, rows };
  });
}

/** The stored raw row and its 1-based position in the uploaded file. */
export type CsvRowPayload = { row: Record<string, string>; row_index: number };

export function csvRowPayload(payload: unknown): CsvRowPayload {
  const value = payload as Partial<CsvRowPayload> | null;
  return {
    row: (value?.row ?? {}) as Record<string, string>,
    row_index: typeof value?.row_index === 'number' ? value.row_index : 0,
  };
}
