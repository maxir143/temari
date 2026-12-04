import { assistantKeyGet } from '@temari/contracts';
import type { QueryHandler } from './pipeline.ts';

/** Only metadata: the ciphertext and the key itself never leave the account scope. */
export const assistantKeyGetHandler: QueryHandler = async (tx, input, ctx) => {
  assistantKeyGet.input.parse(input);
  const row = await tx.query.assistantKeys.findFirst({
    where: (fields, ops) => ops.eq(fields.accountId, ctx.accountId),
  });
  return {
    configured: Boolean(row),
    last4: row?.last4 ?? null,
    version: row?.version ?? null,
    rotated_at: row?.rotatedAt.toISOString() ?? null,
  };
};
