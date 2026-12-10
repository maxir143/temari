import { csvFileList } from '@temari/contracts';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import { csvFiles } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const csvFileListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = csvFileList.input.parse(input);
  const filters: SQL[] = [eq(csvFiles.accountId, ctx.accountId)];
  if (parsed.status) filters.push(eq(csvFiles.status, parsed.status));

  const rows = await tx.select().from(csvFiles)
    .where(and(...filters))
    .orderBy(desc(csvFiles.updatedAt), desc(csvFiles.id));

  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      columns_hash: row.columnsHash,
      row_count: row.rowCount,
      duplicate_count: row.duplicateCount,
      duplicate_strategy: row.duplicateStrategy,
      status: row.status,
      loaded_count: row.loadedCount,
      failed_count: row.failedCount,
      mapping: row.mapping ?? null,
      test_state: row.testState,
      test_summary: row.testSummary ?? null,
      test_run_at: row.testRunAt?.toISOString() ?? null,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })),
  };
};
