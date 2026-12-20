import { accountMe } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accounts, apiKeys, memberships, users } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { QueryHandler } from './pipeline.ts';

export const accountMeHandler: QueryHandler = async (tx, input, ctx) => {
  accountMe.input.parse(input);

  const [account] = await tx
    .select({
      id: accounts.id,
      name: accounts.name,
      country: accounts.country,
      timezone: accounts.timezone,
      otpChannel: accounts.otpChannel,
      firstContact: accounts.firstContact,
    })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .limit(1);
  if (!account) throw new CommandError('not_found', 'account not found');

  let user: { id: string; email: string } | null = null;
  let role: 'owner' | 'admin' | 'agent' | null = null;
  if (ctx.actor.type === 'api_key') {
    const [creator] = await tx
      .select({ id: users.id, email: users.email, role: memberships.role })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.createdByUserId))
      .leftJoin(
        memberships,
        and(
          eq(memberships.accountId, apiKeys.accountId),
          eq(memberships.userId, apiKeys.createdByUserId),
        ),
      )
      .where(and(eq(apiKeys.id, ctx.actor.id), eq(apiKeys.accountId, ctx.accountId)))
      .limit(1);
    if (creator) {
      user = { id: creator.id, email: creator.email };
      if (creator.role === 'owner' || creator.role === 'admin' || creator.role === 'agent') {
        role = creator.role;
      }
    }
  }

  return {
    account: {
      id: account.id,
      name: account.name,
      country: account.country,
      timezone: account.timezone,
      otp_channel: account.otpChannel,
      first_contact: account.firstContact,
    },
    user,
    role,
    scopes: ctx.scopes ?? [],
  };
};
