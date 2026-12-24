import { accountMe } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { QueryHandler } from './pipeline.ts';

export const accountMeHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = accountMe.input.parse(input);

  const [account] = await tx
    .select({
      id: accounts.id,
      email: accounts.email,
      name: accounts.name,
      country: accounts.country,
      timezone: accounts.timezone,
      firstContact: accounts.firstContact,
      humanReply: accounts.humanReply,
      leadRefPolicy: accounts.leadRefPolicy,
      visitCapacity: accounts.visitCapacity,
      refSource: accounts.refSource,
      refId: accounts.refId,
      metadata: accounts.metadata,
    })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .limit(1);
  if (!account) throw new CommandError('not_found', 'account not found');

  return {
    account: {
      id: account.id,
      email: account.email,
      name: account.name,
      country: account.country,
      timezone: account.timezone,
      first_contact: account.firstContact,
      human_reply: account.humanReply,
      lead_ref_policy: account.leadRefPolicy,
      visit_capacity: account.visitCapacity,
      ref_source: account.refSource,
      ref_id: account.refId,
      ...(parsed.include_metadata === true ? { metadata: account.metadata } : {}),
    },
    scopes: ctx.scopes ?? [],
  };
};
