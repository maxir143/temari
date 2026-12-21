import { randomBytes } from 'node:crypto';
import { connectionCreate } from '@temari/contracts';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { sha256Hex } from '../identity.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

function newSecret(): string {
  return `tmrs_${randomBytes(32).toString('base64url')}`;
}

export const connectionCreateHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionCreate.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const secret = newSecret();
  const values = {
    id: newId(),
    accountId: ctx.accountId,
    source: parsed.source,
    name: parsed.name,
    secretHash: sha256Hex(secret),
  };
  const [inserted] = await tx
    .insert(connections)
    .values(values)
    .returning({ id: connections.id });

  return { output: { connection_id: inserted!.id, secret }, events: [] };
};

