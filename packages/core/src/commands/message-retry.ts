import { messageRetry } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { conversations, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['user', 'api_key'];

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
    })
    .from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .where(and(
      eq(messages.id, parsed.message_id),
      eq(messages.accountId, ctx.accountId),
    ))
    .limit(1)
    .for('update');
  if (message?.status !== 'sending') {
    throw new CommandError('invalid_input', 'message not sending');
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
