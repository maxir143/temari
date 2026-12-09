import { z } from 'zod';
import { MessageChannel } from '../message.ts';

// A transport may cap the body harder; the session's ConversationMeta owns that cap.
const body = z.string().trim().min(1).max(4000);

/** Inbound on the owned conversation. A transport resolves the lead before calling it. */
export const messageReceive = {
  name: 'message.receive',
  input: z.object({
    lead_id: z.uuid(),
    body,
    channel: MessageChannel.default('internal'),
    /** Transport id: a retried delivery with the same id stores nothing twice. */
    transport_message_id: z.string().trim().min(1).max(300).optional(),
  }),
  output: z.object({ message_id: z.uuid(), conversation_id: z.uuid() }),
} as const;

/** Outbound answer on the owned conversation. It is the delivered reply, not a queue row. */
export const messageReply = {
  name: 'message.reply',
  input: z.object({
    lead_id: z.uuid(),
    body,
    reply_to_message_id: z.uuid().optional(),
  }),
  output: z.object({ message_id: z.uuid(), conversation_id: z.uuid() }),
} as const;
