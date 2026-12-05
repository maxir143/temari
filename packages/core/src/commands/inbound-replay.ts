import { inboundReceivedV1, inboundReplay } from '@temari/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { inboundRecords, outbox } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const inboundReplayHandler: Handler = async (tx, input, ctx) => {
  const parsed = inboundReplay.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const subject = `inbound_record/${parsed.inbound_record_id}`;

  // Lock the row so two replays cannot both insert a fresh received event.
  const [record] = await tx
    .select()
    .from(inboundRecords)
    .where(and(
      eq(inboundRecords.id, parsed.inbound_record_id),
      eq(inboundRecords.accountId, ctx.accountId),
      inArray(inboundRecords.status, ['blocked', 'received']),
    ))
    .limit(1)
    .for('update');
  if (!record) throw new CommandError('invalid_input', 'inbound record is not replayable');

  const [liveEvent] = await tx
    .select({ id: outbox.id })
    .from(outbox)
    .where(and(
      eq(outbox.accountId, ctx.accountId),
      eq(outbox.type, inboundReceivedV1.type),
      eq(outbox.subject, subject),
      inArray(outbox.status, ['queued', 'processing']),
    ))
    .limit(1);
  if (liveEvent) return { output: { status: 'received' }, events: [] };

  await tx
    .update(inboundRecords)
    .set(record.status === 'blocked'
      ? { status: 'received', reason: null, updatedAt: new Date() }
      : { updatedAt: new Date() })
    .where(eq(inboundRecords.id, record.id));

  return {
    output: { status: 'received' },
    events: [{
      type: inboundReceivedV1.type,
      accountId: ctx.accountId,
      subject,
      data: { inbound_record_id: record.id, connection_id: record.connectionId, source: record.source },
    }],
  };
};
