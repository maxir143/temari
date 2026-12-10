import { csvFileGet } from '@temari/contracts';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { csvFiles, inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { csvRowPayload } from '../ingestion/csv-files.ts';
import { decodeCursor, encodeCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';

const Cursor = z.object({ id: z.uuid() });

export const csvFileGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = csvFileGet.input.parse(input);

  const [file] = await tx.select().from(csvFiles)
    .where(and(eq(csvFiles.id, parsed.file_id), eq(csvFiles.accountId, ctx.accountId)))
    .limit(1);
  if (!file) throw new CommandError('not_found', 'csv_file_not_found');

  const filters: SQL[] = [
    eq(inboundRecords.accountId, ctx.accountId),
    eq(inboundRecords.csvFileId, file.id),
  ];
  if (parsed.state) filters.push(eq(inboundRecords.loadState, parsed.state));
  if (parsed.cursor) {
    const cursor = decodeCursor(Cursor, parsed.cursor);
    if (!cursor) throw new CommandError('invalid_input', 'invalid cursor');
    filters.push(sql`${inboundRecords.id} > ${cursor.id}::uuid`);
  }

  const rows = await tx
    .select({
      id: inboundRecords.id,
      payload: inboundRecords.payload,
      loadState: inboundRecords.loadState,
      loadErrors: inboundRecords.loadErrors,
    })
    .from(inboundRecords)
    .where(and(...filters))
    .orderBy(asc(inboundRecords.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  return {
    file: {
      id: file.id,
      name: file.name,
      category: file.category,
      columns_hash: file.columnsHash,
      row_count: file.rowCount,
      duplicate_count: file.duplicateCount,
      duplicate_strategy: file.duplicateStrategy,
      status: file.status,
      loaded_count: file.loadedCount,
      failed_count: file.failedCount,
      mapping: file.mapping ?? null,
      test_state: file.testState,
      test_summary: file.testSummary ?? null,
      test_run_at: file.testRunAt?.toISOString() ?? null,
      created_at: file.createdAt.toISOString(),
      updated_at: file.updatedAt.toISOString(),
    },
    rows: page.map((row) => ({
      row_index: csvRowPayload(row.payload).row_index,
      load_state: row.loadState,
      load_errors: row.loadErrors ?? [],
    })),
    next_cursor: rows.length > page.length && last ? encodeCursor({ id: last.id }) : null,
  };
};
