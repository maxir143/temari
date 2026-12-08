import { inboundSkip } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { connections, inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

/** A vendor row the poller could not import: kept as a blocked record so it stays visible. */
export const inboundSkipHandler: Handler = async (tx, input, ctx) => {
  const parsed = inboundSkip.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  // No status filter: a row skipped during a 401 still belongs to the account.
  const [connection] = await tx
    .select({ id: connections.id, source: connections.source })
    .from(connections)
    .where(and(
      eq(connections.id, parsed.connection_id),
      eq(connections.accountId, ctx.accountId),
    ))
    .limit(1);
  if (!connection) throw new CommandError('forbidden');

  const id = newId();
  const [inserted] = await tx.insert(inboundRecords).values({
    id,
    accountId: ctx.accountId,
    connectionId: connection.id,
    source: connection.source,
    dedupKey: parsed.dedup_key,
    // JSON null is a value, not an absence: the column is NOT NULL and a vendor row may
    // legitimately be `null` (EasyBroker sends `content: [null]`).
    payload: parsed.payload ?? sql`'null'::jsonb`,
    status: 'blocked',
    reason: parsed.reason,
    blockedPhase: 'transform',
  }).onConflictDoNothing({
    target: [inboundRecords.connectionId, inboundRecords.dedupKey],
  }).returning({ id: inboundRecords.id });

  if (inserted) return { output: { inbound_record_id: inserted.id }, events: [] };

  // A repeat skip is the same failure seen again: update it, never duplicate it.
  const [updated] = await tx
    .update(inboundRecords)
    .set({
      status: 'blocked',
      reason: parsed.reason,
      blockedPhase: 'transform',
      attempts: sql`${inboundRecords.attempts} + 1`,
      updatedAt: new Date(),
    })
    .where(and(
      eq(inboundRecords.connectionId, connection.id),
      eq(inboundRecords.dedupKey, parsed.dedup_key),
    ))
    .returning({ id: inboundRecords.id });
  if (!updated) throw new CommandError('invalid_input', 'skipped inbound record not found');

  return { output: { inbound_record_id: updated.id }, events: [] };
};
