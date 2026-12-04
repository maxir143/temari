import { authLogout } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { apiKeys } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const authLogoutHandler: Handler = async (tx, input, ctx) => {
  authLogout.input.parse(input);
  if (!ctx.accountId || ctx.actor.type !== 'api_key') throw new CommandError('forbidden');

  const [key] = await tx
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, ctx.actor.id), eq(apiKeys.accountId, ctx.accountId)))
    .returning({ id: apiKeys.id });
  if (!key) throw new CommandError('forbidden');

  return { output: { ok: true }, events: [] };
};
