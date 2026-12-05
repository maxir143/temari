import { messageReceive, type MessageChannel, type MessageMeta } from '@temari/contracts';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import {
  findLeadByAddress,
  findOrCreateConversation,
  normalizeAddress,
} from '../conversations/conversation.ts';
import { detectOptOutIntent } from '../conversations/policy.ts';
import { accounts, connections, conversations, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { ingestLead } from '../leads/ingest.ts';
import type { CommandContext, EmittedEvent, Handler, Tx } from '../pipeline.ts';

export type ReceiveInput = {
  channel: MessageChannel;
  from: string;
  body: string;
  provider_message_id: string;
  received_at: string;
  meta?: MessageMeta;
};

/** Shared by real and simulated inbound: both write the same messages and events. */
export async function receiveMessage(
  tx: Tx,
  parsed: ReceiveInput,
  ctx: CommandContext,
  connectionId: string,
): Promise<{ output: { message_id: string; duplicate: boolean }; events: EmittedEvent[] }> {
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [account] = await tx
    .select({ country: accounts.country })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .limit(1);
  if (!account) throw new CommandError('forbidden');

  const address = normalizeAddress(parsed.from, parsed.channel, account.country);
  let leadId = await findLeadByAddress(tx, {
    accountId: ctx.accountId,
    channel: parsed.channel,
    address,
  });
  const events: EmittedEvent[] = [];
  if (!leadId) {
    const ingested = await ingestLead(tx, {
      contacts: [{ kind: parsed.channel === 'email' ? 'email' : 'phone', value: address }],
      source: 'inbound_message',
      source_ref: parsed.provider_message_id,
    }, ctx);
    leadId = ingested.output.lead_id;
    events.push(...ingested.events);
  }

  const conversation = await findOrCreateConversation(tx, {
    accountId: ctx.accountId,
    leadId,
    channel: parsed.channel,
    connectionId,
    leadAddress: address,
  });

  const messageId = newId();
  const [inserted] = await tx.insert(messages).values({
    id: messageId,
    accountId: ctx.accountId,
    conversationId: conversation.id,
    direction: 'inbound',
    body: parsed.body,
    status: 'received',
    providerMessageId: parsed.provider_message_id,
    sentBy: ctx.actor,
    meta: parsed.meta ?? {},
  }).onConflictDoNothing({
    target: [messages.conversationId, messages.providerMessageId],
  }).returning({ id: messages.id });

  if (!inserted) {
    const [existing] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(
        eq(messages.conversationId, conversation.id),
        eq(messages.providerMessageId, parsed.provider_message_id),
      ))
      .limit(1);
    if (!existing) throw new CommandError('invalid_input', 'duplicate message not found');
    return { output: { message_id: existing.id, duplicate: true }, events };
  }

  const receivedAt = new Date(parsed.received_at);
  const now = new Date();
  const lastInboundAt = conversation.lastInboundAt && conversation.lastInboundAt > receivedAt
    ? conversation.lastInboundAt
    : receivedAt;
  await tx.update(conversations)
    .set({ lastInboundAt, updatedAt: now })
    .where(eq(conversations.id, conversation.id));
  await tx.update(leads)
    .set({ updatedAt: now })
    .where(and(eq(leads.id, leadId), eq(leads.accountId, ctx.accountId)));

  if (detectOptOutIntent(parsed.body)) {
    const [flagged] = await tx.update(conversations)
      .set({ optOutRequestedAt: receivedAt, updatedAt: now })
      .where(and(
        eq(conversations.id, conversation.id),
        or(
          isNull(conversations.optOutRequestedAt),
          lt(conversations.optOutRequestedAt, receivedAt),
        ),
      ))
      .returning({ id: conversations.id });
    if (flagged) {
      events.push({
        type: 'temari.lead.opt_out_requested.v1',
        accountId: ctx.accountId,
        subject: `lead/${leadId}`,
        data: { lead_id: leadId, conversation_id: conversation.id, message_id: inserted.id },
      });
    }
  }

  events.push({
    type: 'temari.message.received.v1',
    accountId: ctx.accountId,
    subject: `message/${inserted.id}`,
    data: {
      message_id: inserted.id,
      conversation_id: conversation.id,
      lead_id: leadId,
    },
  });

  return { output: { message_id: inserted.id, duplicate: false }, events };
}

export const messageReceiveHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageReceive.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [connection] = await tx
    .select({ id: connections.id })
    .from(connections)
    .where(and(eq(connections.id, parsed.connection_id), eq(connections.accountId, ctx.accountId)))
    .limit(1);
  if (!connection) throw new CommandError('forbidden');

  return receiveMessage(tx, parsed, ctx, connection.id);
};
