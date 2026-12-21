import { assistantConfigList } from '@temari/contracts';
import { desc, eq } from 'drizzle-orm';
import { columnsToKnobs } from '../assistant/knobs.ts';
import { assistantConfigs } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

/** Newest version first; knobs are reassembled from the typed columns. */
export const assistantConfigListHandler: QueryHandler = async (tx, input, ctx) => {
  assistantConfigList.input.parse(input);
  const rows = await tx.select()
    .from(assistantConfigs)
    .where(eq(assistantConfigs.accountId, ctx.accountId))
    .orderBy(desc(assistantConfigs.version));

  return {
    items: rows.map((row) => ({
      config_id: row.id,
      version: row.version,
      playbook: row.playbook,
      knobs: columnsToKnobs(row),
      is_active: row.isActive,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })),
  };
};
