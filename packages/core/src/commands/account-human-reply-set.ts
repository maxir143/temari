import { accountHumanReplySet } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const accountHumanReplySetHandler: Handler = async (tx, input, ctx) => {
  const parsed = accountHumanReplySet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [updated] = await tx
    .update(accounts)
    .set({ humanReply: parsed.setting, updatedAt: new Date() })
    .where(eq(accounts.id, ctx.accountId))
    .returning({ setting: accounts.humanReply });
  if (!updated) throw new CommandError('not_found', 'account not found');

  return { output: { setting: updated.setting }, events: [] };
};
