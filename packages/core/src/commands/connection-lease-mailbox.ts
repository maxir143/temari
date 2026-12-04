import { connectionLeaseMailbox } from '@temari/contracts';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import type { Handler } from '../pipeline.ts';

/**
 * Internal: select and lease a due mailbox in one statement. SKIP LOCKED keeps
 * two workers from polling the same inbox; expired leases go to the front.
 */
export const connectionLeaseMailboxHandler: Handler = async (tx, input) => {
  const parsed = connectionLeaseMailbox.input.parse(input);
  const candidate = tx
    .select({ id: connections.id })
    .from(connections)
    .where(and(
      inArray(connections.source, parsed.sources),
      eq(connections.status, 'active'),
      or(isNull(connections.leasedUntil), lt(connections.leasedUntil, sql`now()`)),
    ))
    .orderBy(sql`${connections.leasedUntil} nulls first`, connections.id)
    .limit(1)
    .for('update', { skipLocked: true });

  const [row] = await tx.update(connections)
    .set({
      leasedUntil: sql`now() + ${parsed.lease_seconds} * interval '1 second'`,
      leaseOwner: parsed.owner,
    })
    .where(eq(connections.id, candidate))
    .returning({
      connection_id: connections.id,
      account_id: connections.accountId,
      source: connections.source,
      cursor: connections.cursor,
    });
  return { output: row ?? null, events: [] };
};
