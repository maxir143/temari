import { messageStatus, type MessageStatus } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const FORWARD_ORDER: MessageStatus[] = ['queued', 'sending', 'sent', 'delivered', 'read'];

export function isForwardStatus(from: MessageStatus, to: MessageStatus): boolean {
  if (from === to) return true;
  if (to === 'failed') return true;
  const fromIndex = FORWARD_ORDER.indexOf(from);
  const toIndex = FORWARD_ORDER.indexOf(to);
  return fromIndex !== -1 && toIndex > fromIndex;
}

export const messageStatusHandler: Handler = async (tx, input, ctx) => {
  const parsed = messageStatus.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  let where;
  if (parsed.message_id) {
    where = eq(messages.id, parsed.message_id);
  } else if (parsed.conversation_id && parsed.provider_message_id) {
    where = and(
      eq(messages.conversationId, parsed.conversation_id),
      eq(messages.providerMessageId, parsed.provider_message_id),
    );
  } else {
    throw new CommandError('invalid_input');
  }

  const [message] = await tx.select().from(messages).where(where).limit(1);
  if (!message) throw new CommandError('invalid_input', 'message not found');

  const from = message.status as MessageStatus;
  if (parsed.expected_from && from !== parsed.expected_from) {
    return { output: { message_id: message.id, status: from }, events: [] };
  }
  if (!isForwardStatus(from, parsed.status)) {
    throw new CommandError('invalid_input', `invalid status transition: ${from} -> ${parsed.status}`);
  }

  // With message_id, the provider id is a value to store once the provider accepted the send.
  const providerMessageId = parsed.message_id && parsed.provider_message_id && !message.providerMessageId
    ? parsed.provider_message_id
    : undefined;
  const events = [];
  if (from !== parsed.status || providerMessageId) {
    // The guard sits in the UPDATE itself: a dispatch committed after the read above must win.
    const updated = await tx.update(messages)
      .set({
        status: parsed.status,
        error: parsed.error ?? null,
        updatedAt: new Date(),
        ...(providerMessageId ? { providerMessageId } : {}),
      })
      .where(and(
        eq(messages.id, message.id),
        ...(parsed.expected_from ? [eq(messages.status, parsed.expected_from)] : []),
      ))
      .returning({ id: messages.id });
    if (updated.length === 0) {
      // A concurrent commit changed the row after the read: report what it holds now.
      const [current] = await tx.select({ status: messages.status }).from(messages)
        .where(eq(messages.id, message.id)).limit(1);
      if (!current) throw new CommandError('invalid_input', 'message not found');
      return { output: { message_id: message.id, status: current.status as MessageStatus }, events: [] };
    }
  }
  if (from !== parsed.status) {
    events.push({
      type: 'temari.message.status_changed.v1' as const,
      accountId: ctx.accountId,
      subject: `message/${message.id}`,
      data: {
        message_id: message.id,
        from,
        to: parsed.status,
      },
    });
  }

  return { output: { message_id: message.id, status: parsed.status }, events };
};
