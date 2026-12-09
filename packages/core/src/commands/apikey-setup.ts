import { apikeyExchange, apikeySetupIssue } from '@temari/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import { apiKeys, memberships, setupState } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { ROLE_SCOPES, insertApiKey, type Role, type Scope } from '../identity.ts';
import type { Handler, Tx } from '../pipeline.ts';

const SETUP_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The calling key plus its creator's role scopes. A `setup` key can never mint
 * or exchange keys: bootstrap must stop before a human hands over a permanent one.
 */
async function callerKey(tx: Tx, ctx: Parameters<Handler>[2]) {
  if (!ctx.accountId || ctx.actor.type !== 'api_key') throw new CommandError('forbidden');

  const [caller] = await tx
    .select()
    .from(apiKeys)
    .where(and(
      eq(apiKeys.id, ctx.actor.id),
      eq(apiKeys.accountId, ctx.accountId),
      isNull(apiKeys.revokedAt),
    ))
    .limit(1);
  if (!caller || caller.kind === 'setup') throw new CommandError('forbidden');

  const [membership] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(
      eq(memberships.accountId, ctx.accountId),
      eq(memberships.userId, caller.createdByUserId),
    ))
    .limit(1);
  if (!membership || !Object.hasOwn(ROLE_SCOPES, membership.role)) {
    throw new CommandError('forbidden');
  }

  const scopes = ROLE_SCOPES[membership.role as Role]
    .filter((scope): scope is Scope => scope !== 'apikeys:write');
  if (scopes.length === 0) throw new CommandError('forbidden');

  return { userId: caller.createdByUserId, scopes };
}

export const apikeySetupIssueHandler: Handler = async (tx, input, ctx) => {
  apikeySetupIssue.input.parse(input);
  const { userId, scopes } = await callerKey(tx, ctx);

  const expiresAt = new Date(Date.now() + SETUP_TTL_MS);
  const issued = await insertApiKey(tx, {
    accountId: ctx.accountId!,
    userId,
    name: 'Agente (setup)',
    scopes,
    expiresAt,
    kind: 'setup',
  });

  return {
    output: { ...issued, expires_at: expiresAt.toISOString() },
    events: [],
  };
};

export const apikeyExchangeHandler: Handler = async (tx, input, ctx) => {
  const { setup_key_id } = apikeyExchange.input.parse(input);
  const { userId, scopes } = await callerKey(tx, ctx);

  const [target] = await tx
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(
      eq(apiKeys.id, setup_key_id),
      eq(apiKeys.accountId, ctx.accountId!),
      eq(apiKeys.kind, 'setup'),
      isNull(apiKeys.revokedAt),
    ))
    .limit(1);
  if (!target) throw new CommandError('not_found', 'setup_key_not_found');

  // Same transaction: a failed insert must take the revoke with it.
  const now = new Date();
  await tx.update(apiKeys).set({ revokedAt: now }).where(eq(apiKeys.id, target.id));

  const issued = await insertApiKey(tx, {
    accountId: ctx.accountId!,
    userId,
    name: 'agente',
    scopes,
    kind: 'permanent',
  });

  await tx
    .insert(setupState)
    .values({ accountId: ctx.accountId!, guideStartedAt: now, exchangedAt: now })
    .onConflictDoUpdate({
      target: setupState.accountId,
      set: { exchangedAt: now, updatedAt: now },
    });

  return { output: issued, events: [] };
};
