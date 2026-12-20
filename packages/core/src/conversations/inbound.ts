import type { InboundMessage, LeadSource } from '@temari/contracts';
import { accounts } from '../db/schema.ts';
import { eq } from 'drizzle-orm';
import { CommandError } from '../errors.ts';
import { ingestLead } from '../leads/ingest.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import {
  channelContactKind,
  normalizeContactAddress,
  resolveLeadByAddress,
} from './address.ts';
import { receiveMessage } from './receive.ts';

type Result = { leadId: string; events: EmittedEvent[] };

/**
 * The inbound load phase of a conversation message: resolve the lead from the address,
 * ingest it first when nobody owns that address, then store the message.
 */
export async function loadInboundMessage(
  tx: Tx,
  input: {
    accountId: string;
    source: LeadSource;
    connectionId: string | null;
    inboundRecordId: string;
    message: InboundMessage;
  },
  ctx: CommandContext,
): Promise<Result> {
  const { message } = input;
  const kind = channelContactKind(message.channel);
  if (!kind) throw new CommandError('invalid_input', 'channel has no transport address');

  const events: EmittedEvent[] = [];
  let leadId = (await resolveLeadByAddress(tx, {
    accountId: input.accountId,
    channel: message.channel,
    address: message.from_address,
  }))?.leadId;

  if (!leadId) {
    const [account] = await tx
      .select({ country: accounts.country })
      .from(accounts)
      .where(eq(accounts.id, input.accountId))
      .limit(1);
    if (!account) throw new CommandError('forbidden');
    const address = normalizeContactAddress(kind, message.from_address, account.country);
    if (!address) throw new CommandError('invalid_input', 'sender address is not valid');

    const ingested = await ingestLead(tx, {
      contacts: [{ kind, value: address }],
      source: input.source,
      inbound_record_id: input.inboundRecordId,
    }, ctx);
    leadId = ingested.output.lead_id;
    events.push(...ingested.events);
  }

  const received = await receiveMessage(tx, {
    lead_id: leadId,
    body: message.body,
    channel: message.channel,
    ...(message.ref_source !== undefined && message.ref_id !== undefined
      ? { ref_source: message.ref_source, ref_id: message.ref_id }
      : {}),
    ...(message.transport_ref ? { transport_ref: message.transport_ref } : {}),
    ...(input.connectionId ? { connection_id: input.connectionId } : {}),
    lead_address: message.from_address,
  }, ctx);
  events.push(...received.events);

  return { leadId, events };
}
