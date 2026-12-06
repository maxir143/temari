import { randomBytes } from 'node:crypto';
import { connectionCreate } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import type { Db } from '../db/client.ts';
import { CommandError } from '../errors.ts';
import { hashesMatch, sha256Hex } from '../identity.ts';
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
  const inserted = await (parsed.source === 'simulated'
    ? tx.insert(connections).values(values).onConflictDoNothing()
    : tx.insert(connections).values(values)
  ).returning({ id: connections.id });

  if (parsed.source === 'simulated' && inserted.length === 0) {
    const [existing] = await tx
      .select({ id: connections.id })
      .from(connections)
      .where(and(
        eq(connections.accountId, ctx.accountId),
        eq(connections.source, 'simulated'),
        eq(connections.status, 'active'),
      ))
      .limit(1);
    if (!existing) throw new CommandError('invalid_input', 'No hay una conexión simulada activa');
    // The returned one-time secret must match the already-stored connection.
    await tx.update(connections)
      .set({ secretHash: sha256Hex(secret) })
      .where(eq(connections.id, existing.id));
    return { output: { connection_id: existing.id, secret }, events: [] };
  }

  return { output: { connection_id: inserted[0]!.id, secret }, events: [] };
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
