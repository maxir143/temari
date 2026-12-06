import { messageRetry } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { connections, conversations, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['user', 'api_key'];
// Provider sends are capped at 60s: after this no earlier attempt can still run or overwrite the retry.
const MIN_SENDING_MS = 5 * 60_000;

/** Human recovery for an ambiguous send: reclaim the message and ask dispatch to run again. */
export const messageRetryHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageRetry.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!ACTOR_TYPES.includes(ctx.actor.type)) throw new CommandError('forbidden');

  const [message] = await tx
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      channel: conversations.channel,
      connectionId: conversations.connectionId,
      status: messages.status,
      updatedAt: messages.updatedAt,
      connectionStatus: connections.status,
    })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .innerJoin(connections, eq(conversations.connectionId, connections.id))
    .where(and(
      eq(messages.id, parsed.message_id),
      eq(messages.accountId, ctx.accountId),
    ))
    .limit(1)
    .for('update', { of: messages });
  if (message?.status !== 'sending') {
    throw new CommandError('invalid_input', 'message not sending');
  }
  if (message.connectionStatus !== 'active') {
    throw new CommandError('invalid_input', 'connection not active');
  }
  if (Date.now() - message.updatedAt.getTime() < MIN_SENDING_MS) {
    throw new CommandError('invalid_input', 'send may still be in flight');
  }

  await tx.update(messages)
    .set({ status: 'queued', updatedAt: new Date() })
    .where(eq(messages.id, message.id));

  return {
    output: { retried: true },
    events: [{
      type: 'temari.message.outbound_requested.v1',
      accountId: ctx.accountId,
      subject: `message/${message.id}`,
      data: {
        message_id: message.id,
        conversation_id: message.conversationId,
        channel: message.channel,
        connection_id: message.connectionId,
      },
      lane: `send:${message.connectionId}`,
    }],
  };
};
