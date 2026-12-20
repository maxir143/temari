import { accountVisitCapacitySet } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const accountVisitCapacitySetHandler: Handler = async (tx, input, ctx) => {
  const parsed = accountVisitCapacitySet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [updated] = await tx
    .update(accounts)
    .set({ visitCapacity: parsed.visit_capacity, updatedAt: new Date() })
    .where(eq(accounts.id, ctx.accountId))
    .returning({ visitCapacity: accounts.visitCapacity });
  if (!updated) throw new CommandError('not_found', 'account not found');

  return { output: { visit_capacity: updated.visitCapacity }, events: [] };
};
