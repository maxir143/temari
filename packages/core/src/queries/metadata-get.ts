import { metadataGet } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { metadataTables } from '../metadata.ts';
import type { QueryHandler } from './pipeline.ts';

export const metadataGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = metadataGet.input.parse(input);
  const { entity, id } = parsed;

  if (entity === 'account') {
    if (id !== ctx.accountId) throw new CommandError('not_found', 'account not found');
    const [row] = await tx.select({ metadata: accounts.metadata }).from(accounts)
      .where(eq(accounts.id, ctx.accountId)).limit(1);
    if (!row) throw new CommandError('not_found', 'account not found');
    return { id, metadata: row.metadata };
  }

  const table = metadataTables[entity];
  const [row] = await tx.select({ metadata: table.metadata }).from(table)
    .where(and(eq(table.id, id), eq(table.accountId, ctx.accountId))).limit(1);
  if (!row) throw new CommandError('not_found', `${entity} not found`);
  return { id, metadata: row.metadata };
};
