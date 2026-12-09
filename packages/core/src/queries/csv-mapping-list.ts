import { csvMappingList } from '@temari/contracts';
import { and, asc, eq, type SQL } from 'drizzle-orm';
import { csvMappings } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const csvMappingListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = csvMappingList.input.parse(input);
  const filters: SQL[] = [eq(csvMappings.accountId, ctx.accountId)];
  if (parsed.target) filters.push(eq(csvMappings.target, parsed.target));

  const rows = await tx.select().from(csvMappings)
    .where(and(...filters))
    .orderBy(asc(csvMappings.name));

  return {
    items: rows.map((row) => ({
      id: row.id,
      target: row.target,
      name: row.name,
      mapping: row.mapping,
      columns_hash: row.columnsHash,
      proven: row.proven,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })),
  };
};
