import { connectionCreate } from '@temari/contracts';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

export const connectionCreateHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionCreate.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [inserted] = await tx
    .insert(connections)
    .values({
      id: newId(),
      accountId: ctx.accountId,
      source: parsed.source,
      name: parsed.name,
    })
    .returning({ id: connections.id });

  return { output: { connection_id: inserted!.id }, events: [] };
};
