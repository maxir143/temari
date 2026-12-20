import { accountFirstContactSet } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const accountFirstContactSetHandler: Handler = async (tx, input, ctx) => {
  const parsed = accountFirstContactSet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [updated] = await tx
    .update(accounts)
    .set({ firstContact: parsed.setting, updatedAt: new Date() })
    .where(eq(accounts.id, ctx.accountId))
    .returning({ setting: accounts.firstContact });
  if (!updated) throw new CommandError('not_found', 'account not found');

  return { output: { setting: updated.setting }, events: [] };
};
