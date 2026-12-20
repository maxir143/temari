import { InboundMessage, inboundLoad, leadIngest, propertyUpsert, type LeadSource } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { inboundRecords } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { loadInboundMessage } from '../conversations/inbound.ts';
import { ingestLead } from '../leads/ingest.ts';
import { loadNeutralProperty } from '../inventory/property.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

export const inboundLoadHandler: Handler = async (tx, input, ctx) => {
  const parsed = inboundLoad.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [record] = await tx
    .select()
    .from(inboundRecords)
    .where(and(
      eq(inboundRecords.id, parsed.inbound_record_id),
      eq(inboundRecords.accountId, ctx.accountId),
      eq(inboundRecords.status, 'transformed'),
    ))
    .limit(1);
  if (!record) throw new CommandError('invalid_input', 'inbound record is not transformed');

  const base = {
    accountId: ctx.accountId,
    subject: `inbound_record/${record.id}`,
    data: { inbound_record_id: record.id, connection_id: record.connectionId, source: record.source },
  };

  let result: {
    output: { lead_id?: string; property_id?: string };
    events: EmittedEvent[];
  };
  let loadedProperty = false;
  try {
    const message = InboundMessage.safeParse(record.transformed);
    const lead = leadIngest.input.safeParse(record.transformed);
    if (message.success) {
      // A transport message: the address decides the lead, and a new address is ingested first.
      const loaded = await loadInboundMessage(tx, {
        accountId: ctx.accountId,
        source: record.source as LeadSource,
        connectionId: record.connectionId,
        inboundRecordId: record.id,
        message: message.data,
      }, ctx);
      result = { output: { lead_id: loaded.leadId }, events: loaded.events };
    } else if (lead.success) {
      result = await ingestLead(
        tx,
        { ...lead.data, inbound_record_id: record.id },
        ctx,
        parsed.duplicate_strategy ?? lead.data.on_duplicate ?? 'append',
      );
    } else {
      const property = propertyUpsert.input.safeParse(record.transformed);
      if (!property.success) throw new CommandError('invalid_input', 'stored transformed record is invalid');
      loadedProperty = true;
      result = await loadNeutralProperty(tx, property.data, ctx);
    }
  } catch (error) {
    if (!(error instanceof CommandError) || error.code !== 'invalid_input') throw error;
    await tx
      .update(inboundRecords)
      .set({
        status: 'blocked',
        reason: error.message,
        blockedPhase: 'load',
        ...(record.csvFileId ? { loadState: 'failed', loadErrors: [error.message] } : {}),
        updatedAt: new Date(),
      })
      .where(eq(inboundRecords.id, record.id));
    return {
      output: { status: 'blocked' },
      events: [{
        type: 'temari.inbound.blocked.v1',
        ...base,
        data: { ...base.data, reason: error.message, phase: 'load' },
      }],
    };
  }

  await tx
    .update(inboundRecords)
    .set({
      status: 'loaded',
      leadId: loadedProperty ? null : result.output.lead_id,
      reason: null,
      blockedPhase: null,
      ...(record.csvFileId ? { loadState: 'loaded', loadErrors: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(inboundRecords.id, record.id));

  return {
    output: loadedProperty
      ? { status: 'loaded', property_id: result.output.property_id }
      : { status: 'loaded', lead_id: result.output.lead_id },
    events: result.events,
  };
};
