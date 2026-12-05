import { connectionLinkMetaPage } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

/** Internal: upsert a Meta page connection after OAuth. Credentials arrive encrypted. */
export const connectionLinkMetaPageHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionLinkMetaPage.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [row] = await tx.insert(connections).values({
    id: newId(),
    accountId: ctx.accountId,
    source: 'meta_lead_ads',
    name: parsed.page_name,
    credentials: parsed.credentials,
    externalRef: parsed.page_id,
    status: 'active',
  }).onConflictDoUpdate({
    target: [connections.source, connections.externalRef],
    set: {
      name: parsed.page_name,
      credentials: parsed.credentials,
      status: 'active',
    },
    where: eq(connections.accountId, ctx.accountId),
  }).returning({ id: connections.id });
  if (!row) throw new CommandError('forbidden');

  return {
    output: { connection_id: row.id },
    events: [{
      type: 'temari.connection.meta_page_linked.v1',
      accountId: ctx.accountId,
      subject: `connection/${row.id}`,
      data: { connection_id: row.id, page_id: parsed.page_id },
    }],
  };
};

/** Ciphertext for a page token, or null when the connection is missing/disabled. */
export async function loadConnectionCredentials(
  db: Db,
  accountId: string,
  connectionId: string,
): Promise<string | null> {
  const [connection] = await db
    .select({ credentials: connections.credentials })
    .from(connections)
    .where(and(
      eq(connections.id, connectionId),
      eq(connections.accountId, accountId),
      eq(connections.status, 'active'),
    ))
    .limit(1);
  return connection?.credentials ?? null;
}
