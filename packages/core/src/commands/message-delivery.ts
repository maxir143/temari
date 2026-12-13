import { messageDelivery, type MessageStatus } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversations, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';

/** Delivery moves forward only: a provider receipt never walks a message back. */
const RANK: Partial<Record<MessageStatus, number>> = {
  queued: 0,
  sending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

/**
 * A transport receipt (or the worker's dispatch result) writes the message status.
 * `failed` is reachable from every status; nothing else moves backwards, and
 * `sending` is never reset because the provider may have accepted the message.
 */
export const messageDeliveryHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageDelivery.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  const [stored] = await tx
    .select({
      id: messages.id,
      status: messages.status,
      channel: messages.channel,
      direction: messages.direction,
      conversationId: messages.conversationId,
      leadId: conversations.leadId,
    })
    .from(messages)
    .innerJoin(conversations, and(
      eq(conversations.id, messages.conversationId),
      eq(conversations.accountId, messages.accountId),
    ))
    .where(and(eq(messages.id, parsed.message_id), eq(messages.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!stored) throw new CommandError('invalid_input', 'message not found');
  if (stored.direction !== 'outbound') throw new CommandError('invalid_input', 'message is inbound');
  if (stored.status === parsed.status) {
    return { output: { message_id: stored.id, status: stored.status }, events: [] };
  }

  const current = RANK[stored.status as MessageStatus];
  const target = RANK[parsed.status];
  const backward = stored.status !== 'failed'
    && parsed.status !== 'failed'
    && current !== undefined
    && target !== undefined
    && target <= current;
  if (backward) throw new CommandError('invalid_input', `cannot move ${stored.status} to ${parsed.status}`);

  await tx.update(messages)
    .set({
      status: parsed.status,
      ...(parsed.transport_message_id ? { transportMessageId: parsed.transport_message_id } : {}),
      ...(parsed.status === 'failed' ? { error: parsed.error ?? 'delivery failed' } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(messages.id, stored.id), eq(messages.accountId, accountId)));

  const base = {
    accountId,
    subject: `lead/${stored.leadId}`,
    data: {
      lead_id: stored.leadId,
      conversation_id: stored.conversationId,
      message_id: stored.id,
      channel: stored.channel,
    },
  };
  const events: EmittedEvent[] = [];
  if (parsed.status === 'sent' || parsed.status === 'delivered') {
    events.push({ type: 'temari.message.sent.v1', ...base, data: { ...base.data, status: parsed.status } });
  } else if (parsed.status === 'failed') {
    events.push({
      type: 'temari.message.failed.v1',
      ...base,
      data: { ...base.data, error: parsed.error ?? 'delivery failed' },
    });
  }

  return { output: { message_id: stored.id, status: parsed.status }, events };
};
