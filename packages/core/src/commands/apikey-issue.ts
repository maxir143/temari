import { apikeyIssue } from '@temari/contracts';
import { CommandError } from '../errors.ts';
import { ALL_SCOPES, insertApiKey, type Scope } from '../identity.ts';
import type { Handler } from '../pipeline.ts';

export const apikeyIssueHandler: Handler = async (tx, input, ctx) => {
  const parsed = apikeyIssue.input.parse(input);

  if (!ctx.accountId || (ctx.actor.type !== 'api_key' && ctx.actor.type !== 'operator')) {
    throw new CommandError('forbidden');
  }

  const allowed: Scope[] = ctx.actor.type === 'operator' ? ALL_SCOPES : (ctx.scopes ?? []);
  if (
    !allowed.includes('apikeys:write') ||
    !parsed.scopes.every((scope) => allowed.includes(scope))
  ) {
    throw new CommandError('forbidden');
  }

  return {
    output: await insertApiKey(tx, {
      accountId: ctx.accountId,
      name: parsed.name,
      scopes: parsed.scopes,
    }),
    events: [],
  };
};
