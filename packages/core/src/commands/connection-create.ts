import { createHash, randomBytes } from 'node:crypto';
import { connectionCreate } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import type { Db } from '../db/client.ts';
import { CommandError } from '../errors.ts';
import { hashesMatch } from '../identity.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function newSecret(): string {
  return `tmrs_${randomBytes(32).toString('base64url')}`;
}

export const connectionCreateHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionCreate.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const id = newId();
  const secret = newSecret();
  await tx.insert(connections).values({
    id,
    accountId: ctx.accountId,
    source: parsed.source,
    name: parsed.name,
    secretHash: sha256Hex(secret),
  });

  return { output: { connection_id: id, secret }, events: [] };
};

export async function verifyConnectionSecret(
  db: Db,
  connectionId: string,
  secret: string,
): Promise<{ accountId: string; source: string } | null> {
  const [connection] = await db
    .select({ accountId: connections.accountId, source: connections.source, secretHash: connections.secretHash })
    .from(connections)
    .where(and(eq(connections.id, connectionId), eq(connections.status, 'active')))
    .limit(1);
  if (!connection?.secretHash || !hashesMatch(connection.secretHash, sha256Hex(secret))) {
    return null;
  }
  return { accountId: connection.accountId, source: connection.source };
}

export async function findConnectionByRef(
  db: Db,
  source: string,
  externalRef: string,
): Promise<{ connectionId: string; accountId: string } | null> {
  const [connection] = await db
    .select({ id: connections.id, accountId: connections.accountId })
    .from(connections)
    .where(and(
      eq(connections.source, source),
      eq(connections.externalRef, externalRef),
      eq(connections.status, 'active'),
    ))
    .limit(1);
  return connection ? { connectionId: connection.id, accountId: connection.accountId } : null;
}
