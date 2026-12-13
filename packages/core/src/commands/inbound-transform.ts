import { inboundTransform } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const inboundTransformHandler: Handler = async (tx, input, ctx) => {
  const parsed = inboundTransform.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [record] = await tx
    .select()
    .from(inboundRecords)
    .where(and(
      eq(inboundRecords.id, parsed.inbound_record_id),
      eq(inboundRecords.accountId, ctx.accountId),
      eq(inboundRecords.status, 'received'),
    ))
    .limit(1);
  if (!record) throw new CommandError('invalid_input', 'inbound record is not received');

  const base = {
    accountId: ctx.accountId,
    subject: `inbound_record/${record.id}`,
    data: { inbound_record_id: record.id, connection_id: record.connectionId, source: record.source },
  };

  if (parsed.error !== undefined) {
    await tx
      .update(inboundRecords)
      .set({
        status: 'blocked',
        reason: parsed.error,
        blockedPhase: 'transform',
        // A CSV file row is flagged in place; the file itself keeps loading.
        ...(record.csvFileId ? { loadState: 'failed', loadErrors: [parsed.error] } : {}),
        updatedAt: new Date(),
      })
      .where(eq(inboundRecords.id, record.id));
    return {
      output: { status: 'blocked' },
      events: [{
        type: 'temari.inbound.blocked.v1',
        ...base,
        data: { ...base.data, reason: parsed.error, phase: 'transform' },
      }],
    };
  }

  const neutral = parsed.lead ?? parsed.property ?? parsed.message;

  await tx
    .update(inboundRecords)
    .set({
      status: 'transformed',
      transformed: neutral,
      reason: null,
      blockedPhase: null,
      updatedAt: new Date(),
    })
    .where(eq(inboundRecords.id, record.id));

  return {
    output: { status: 'transformed' },
    events: [{ type: 'temari.inbound.transformed.v1', ...base, lane: `ingest:${record.connectionId}` }],
  };
};
