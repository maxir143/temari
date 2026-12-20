import { accountOtpChannelSet } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const accountOtpChannelSetHandler: Handler = async (tx, input, ctx) => {
  const parsed = accountOtpChannelSet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [updated] = await tx
    .update(accounts)
    .set({ otpChannel: parsed.channel, updatedAt: new Date() })
    .where(eq(accounts.id, ctx.accountId))
    .returning({ channel: accounts.otpChannel });
  if (!updated) throw new CommandError('not_found', 'account not found');

  return { output: { channel: updated.channel }, events: [] };
};
