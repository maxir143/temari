import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { connections } from '../db/schema.ts';

export type SourceConnection = {
  connectionId: string;
  accountId: string;
  externalRef: string | null;
  credentials: string | null;
};

/** Ciphertext for an active connection of a given source, scoped by its id. */
export async function loadConnectionForSource(
  db: Db,
  connectionId: string,
  source: string,
): Promise<SourceConnection | null> {
  // Webhook ids are user input: a malformed uuid must be a 404/403, not a database error.
  if (!z.uuid().safeParse(connectionId).success) return null;
  const [row] = await db
    .select({
      connectionId: connections.id,
      accountId: connections.accountId,
      externalRef: connections.externalRef,
      credentials: connections.credentials,
    })
    .from(connections)
    .where(and(
      eq(connections.id, connectionId),
      eq(connections.source, source),
      eq(connections.status, 'active'),
    ))
    .limit(1);
  return row ?? null;
}

export type MailboxConnection = {
  connectionId: string;
  accountId: string;
  externalRef: string | null;
  credentials: string | null;
  cursor: string | null;
};
