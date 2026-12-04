import { apikeyRevoke } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { apiKeys } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const apikeyRevokeHandler: Handler = async (tx, input, ctx) => {
  const { api_key_id } = apikeyRevoke.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [key] = await tx
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, api_key_id), eq(apiKeys.accountId, ctx.accountId)))
    .limit(1);
  if (!key) throw new CommandError('forbidden');

  await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, api_key_id));

  return { output: { revoked: true }, events: [] };
};
