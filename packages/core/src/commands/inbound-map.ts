import { inboundMap } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { ingestLead } from '../leads/ingest.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

export const inboundMapHandler: Handler = async (tx, input, ctx) => {
  const parsed = inboundMap.input.parse(input);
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
      .set({ status: 'blocked', reason: parsed.error, updatedAt: new Date() })
      .where(eq(inboundRecords.id, record.id));
    const event: EmittedEvent = {
      type: 'temari.inbound.blocked.v1',
      ...base,
      data: { ...base.data, reason: parsed.error },
    };
    return { output: { status: 'blocked' }, events: [event] };
  }

  const lead = await ingestLead(
    tx,
    { ...parsed.lead!, inbound_record_id: record.id },
    ctx,
  );
  await tx
    .update(inboundRecords)
    .set({ status: 'mapped', leadId: lead.output.lead_id, reason: null, updatedAt: new Date() })
    .where(eq(inboundRecords.id, record.id));

  return { output: { status: 'mapped', lead_id: lead.output.lead_id }, events: lead.events };
};
