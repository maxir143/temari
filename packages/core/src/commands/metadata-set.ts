import { metadataSet } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { mergeMetadata, metadataTables } from '../metadata.ts';
import type { Handler } from '../pipeline.ts';

export const metadataSetHandler: Handler = async (tx, input, ctx) => {
  const parsed = metadataSet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const { entity, id } = parsed;

  if (entity === 'account') {
    if (id !== ctx.accountId) throw new CommandError('not_found', 'account not found');
    const [row] = await tx.select({ metadata: accounts.metadata }).from(accounts)
      .where(eq(accounts.id, ctx.accountId)).limit(1).for('update');
    if (!row) throw new CommandError('not_found', 'account not found');
    const metadata = mergeMetadata(row.metadata, parsed.metadata);
    await tx.update(accounts).set({ metadata }).where(eq(accounts.id, ctx.accountId));
    return { output: { id, metadata }, events: [] };
  }

  const table = metadataTables[entity];
  const where = and(eq(table.id, id), eq(table.accountId, ctx.accountId));
  const [row] = await tx.select({ metadata: table.metadata }).from(table)
    .where(where).limit(1).for('update');
  if (!row) throw new CommandError('not_found', `${entity} not found`);

  const metadata = mergeMetadata(row.metadata, parsed.metadata);
  await tx.update(table).set({ metadata }).where(where);
  return { output: { id, metadata }, events: [] };
};
