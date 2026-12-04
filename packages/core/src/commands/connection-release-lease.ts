import { connectionReleaseLease } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Internal: only the owner can hand a mailbox back for the next poll. */
export const connectionReleaseLeaseHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionReleaseLease.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [row] = await tx.update(connections)
    .set({ leasedUntil: null, leaseOwner: null })
    .where(and(
      eq(connections.id, parsed.connection_id),
      eq(connections.accountId, ctx.accountId),
      eq(connections.leaseOwner, parsed.owner),
    ))
    .returning({ id: connections.id });

  return { output: { released: Boolean(row) }, events: [] };
};
