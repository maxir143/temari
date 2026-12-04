import { inboundReplay } from '@temari/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const inboundReplayHandler: Handler = async (tx, input, ctx) => {
  const parsed = inboundReplay.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [record] = await tx
    .select()
    .from(inboundRecords)
    .where(and(
      eq(inboundRecords.id, parsed.inbound_record_id),
      eq(inboundRecords.accountId, ctx.accountId),
      inArray(inboundRecords.status, ['blocked', 'received']),
    ))
    .limit(1);
  if (!record) throw new CommandError('invalid_input', 'inbound record is not replayable');

  await tx
    .update(inboundRecords)
    .set(record.status === 'blocked'
      ? { status: 'received', reason: null, updatedAt: new Date() }
      : { updatedAt: new Date() })
    .where(eq(inboundRecords.id, record.id));

  return {
    output: { status: 'received' },
    events: [{
      type: 'temari.inbound.received.v1',
      accountId: ctx.accountId,
      subject: `inbound_record/${record.id}`,
      data: { inbound_record_id: record.id, connection_id: record.connectionId, source: record.source },
    }],
  };
};
