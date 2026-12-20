import { accountLeadRefPolicySet } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const accountLeadRefPolicySetHandler: Handler = async (tx, input, ctx) => {
  const parsed = accountLeadRefPolicySet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [updated] = await tx
    .update(accounts)
    .set({ leadRefPolicy: parsed.policy, updatedAt: new Date() })
    .where(eq(accounts.id, ctx.accountId))
    .returning({ policy: accounts.leadRefPolicy });
  if (!updated) throw new CommandError('not_found', 'account not found');

  return { output: { policy: updated.policy }, events: [] };
};
