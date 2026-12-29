import { queries, type QueryName } from '@temari/contracts';
import type { Db } from '../db/client.ts';
import { withAccount, type Tx } from '../db/scope.ts';
import { CommandError } from '../errors.ts';
import { QUERY_ACCESS } from '../identity.ts';
import { resolveLeadInput } from '../leads/merge.ts';
import type { CommandContext } from '../pipeline.ts';
import { defaultQueryHandlers } from './index.ts';

/** `country` is the market a run reads for, when it is not the account's own. */
export type QueryContext = CommandContext & { accountId: string; country?: string };

/** Input is `any` because the pipeline narrows it with the query contract first. */
export type QueryHandler = (tx: Tx, input: any, ctx: QueryContext) => Promise<unknown>;

/** Reads use the same scope checks as commands, but no outbox and no idempotency. */
export async function executeQuery(
  db: Db,
  name: QueryName,
  rawInput: unknown,
  ctx: CommandContext & { country?: string },
  handlers: Partial<Record<QueryName, QueryHandler>> = defaultQueryHandlers,
): Promise<unknown> {
  if (!Object.hasOwn(queries, name)) {
    throw new CommandError('unknown_command', `Unknown query: ${String(name)}`);
  }

  const parsedInput = queries[name].input.safeParse(rawInput);
  if (!parsedInput.success) {
    throw new CommandError(
      'invalid_input',
      `Invalid input for ${String(name)}`,
      parsedInput.error.issues,
    );
  }

  const access = QUERY_ACCESS[name];
  if (!ctx.accountId || !ctx.scopes?.includes(access)) {
    throw new CommandError('forbidden', `Forbidden: ${name}`);
  }

  const handler = handlers[name];
  if (!handler) {
    throw new CommandError('unknown_command', `No handler for query: ${String(name)}`);
  }

  const result = await withAccount(db, ctx.accountId, async (tx) =>
    handler(
      tx,
      await resolveLeadInput(tx, ctx.accountId, parsedInput.data),
      { ...ctx, accountId: ctx.accountId! },
    ));

  return (queries[name].output as { parse(value: unknown): unknown }).parse(result);
}
