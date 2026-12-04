import { assistantKeyRemove } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { assistantKeys } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Removing the key deletes the ciphertext; the platform fallback applies on the next run. */
export const assistantKeyRemoveHandler: Handler = async (tx, input, ctx) => {
  assistantKeyRemove.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  await tx.delete(assistantKeys).where(eq(assistantKeys.accountId, ctx.accountId));
  return { output: { removed: true }, events: [] };
};
