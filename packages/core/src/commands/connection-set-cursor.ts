import { connectionSetCursor } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/**
 * Internal: the poller commits a cursor only while it still owns an unexpired
 * lease and the cursor has not moved underneath it.
 */
export const connectionSetCursorHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionSetCursor.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [row] = await tx.update(connections)
    .set({ cursor: parsed.cursor })
    .where(and(
      eq(connections.id, parsed.connection_id),
      eq(connections.accountId, ctx.accountId),
      eq(connections.status, 'active'),
      eq(connections.leaseOwner, parsed.owner),
      sql`${connections.leasedUntil} > now()`,
      sql`${connections.cursor} is not distinct from ${parsed.expected_cursor}`,
    ))
    .returning({ id: connections.id });

  return { output: { updated: Boolean(row) }, events: [] };
};
