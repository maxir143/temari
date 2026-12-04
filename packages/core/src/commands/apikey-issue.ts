import { apikeyIssue } from '@temari/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import { apiKeys, memberships } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { ROLE_SCOPES, insertApiKey, type Role, type Scope } from '../identity.ts';
import type { Handler } from '../pipeline.ts';

export const apikeyIssueHandler: Handler = async (tx, input, ctx) => {
  const parsed = apikeyIssue.input.parse(input);

  if (
    !ctx.accountId ||
    ctx.actor.type !== 'api_key' ||
    !parsed.scopes.every((scope) => ctx.scopes?.includes(scope))
  ) {
    throw new CommandError('forbidden');
  }

  const [caller] = await tx
    .select()
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.id, ctx.actor.id),
        eq(apiKeys.accountId, ctx.accountId),
        isNull(apiKeys.revokedAt),
      ),
    )
    .limit(1);
  if (!caller) throw new CommandError('forbidden');

  const [membership] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(
      and(
        eq(memberships.accountId, ctx.accountId),
        eq(memberships.userId, caller.createdByUserId),
      ),
    )
    .limit(1);
  if (!membership || !Object.hasOwn(ROLE_SCOPES, membership.role)) {
    throw new CommandError('forbidden');
  }

  const role = membership.role as Role;
  const allowed = caller.scopes.filter((scope): scope is Scope => ROLE_SCOPES[role].includes(scope as Scope));
  if (!parsed.scopes.every((scope) => allowed.includes(scope))) {
    throw new CommandError('forbidden');
  }

  return {
    output: await insertApiKey(tx, {
      accountId: ctx.accountId,
      userId: caller.createdByUserId,
      name: parsed.name,
      scopes: parsed.scopes,
    }),
    events: [],
  };
};
