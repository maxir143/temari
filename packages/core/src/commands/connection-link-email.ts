import { connectionLinkEmail } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

/**
 * Internal: one connection per mailbox address and provider within an account.
 * Credentials arrive encrypted, like `connection.link_meta_page`.
 */
export const connectionLinkEmailHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionLinkEmail.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const name = parsed.name ?? parsed.email;
  const [row] = await tx.insert(connections).values({
    id: newId(),
    accountId: ctx.accountId,
    source: parsed.source,
    name,
    credentials: parsed.credentials,
    externalRef: parsed.email,
    ...(parsed.cursor ? { cursor: parsed.cursor } : {}),
    status: 'active',
  }).onConflictDoUpdate({
    target: [connections.source, connections.externalRef],
    set: {
      credentials: parsed.credentials,
      // A token refresh changes only credentials: no status, name or cursor reset.
      ...(parsed.name ? { name: parsed.name } : {}),
      ...(parsed.cursor ? { cursor: parsed.cursor } : {}),
      ...(parsed.status ? { status: parsed.status } : {}),
    },
    where: eq(connections.accountId, ctx.accountId),
  }).returning({ id: connections.id });
  if (!row) throw new CommandError('forbidden');

  return { output: { connection_id: row.id }, events: [] };
};
