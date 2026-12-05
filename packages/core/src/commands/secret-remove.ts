import { secretRemove } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accountSecrets, modelSlots } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Removing a bound secret would silently stop a slot; the caller must rebind first. */
export const secretRemoveHandler: Handler = async (tx, input, ctx) => {
  const parsed = secretRemove.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const bound = await tx.query.modelSlots.findFirst({
    where: (fields, ops) => and(
      eq(fields.secretId, parsed.secret_id),
      eq(fields.accountId, ctx.accountId!),
    ),
  });
  if (bound) throw new CommandError('invalid_input', 'secret_in_use');

  await tx.delete(accountSecrets).where(and(
    eq(accountSecrets.id, parsed.secret_id),
    eq(accountSecrets.accountId, ctx.accountId),
  ));
  return { output: { removed: true }, events: [] };
};
