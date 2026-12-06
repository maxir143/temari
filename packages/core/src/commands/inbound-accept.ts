import { inboundAccept } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { connections, inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { canonicalHash } from '../serialization.ts';
import type { Handler } from '../pipeline.ts';

export const inboundAcceptHandler: Handler = async (tx, input, ctx) => {
  const parsed = inboundAccept.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [connection] = await tx
    .select({ id: connections.id, source: connections.source })
    .from(connections)
    .where(and(
      eq(connections.id, parsed.connection_id),
      eq(connections.accountId, ctx.accountId),
      eq(connections.status, 'active'),
    ))
    .limit(1);
  if (!connection) throw new CommandError('forbidden');

  const dedupKey = parsed.dedup_key ?? canonicalHash(parsed.payload);
  const id = newId();
  const [inserted] = await tx.insert(inboundRecords).values({
    id,
    accountId: ctx.accountId,
    connectionId: connection.id,
    source: connection.source,
    dedupKey,
    payload: parsed.payload,
  }).onConflictDoNothing({
    target: [inboundRecords.connectionId, inboundRecords.dedupKey],
  }).returning({ id: inboundRecords.id });

  if (!inserted) {
    const [existing] = await tx
      .select({ id: inboundRecords.id })
      .from(inboundRecords)
      .where(and(
        eq(inboundRecords.connectionId, connection.id),
        eq(inboundRecords.dedupKey, dedupKey),
      ))
      .limit(1);
    if (!existing) throw new CommandError('invalid_input', 'duplicate inbound record not found');
    return { output: { inbound_record_id: existing.id, duplicate: true }, events: [] };
  }

  return {
    output: { inbound_record_id: inserted.id, duplicate: false },
    events: [{
      type: 'temari.inbound.received.v1',
      accountId: ctx.accountId,
      subject: `inbound_record/${inserted.id}`,
      lane: `ingest:${connection.id}`,
      data: { inbound_record_id: inserted.id, connection_id: connection.id, source: connection.source },
    }],
  };
};
