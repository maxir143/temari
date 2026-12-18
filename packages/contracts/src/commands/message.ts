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
    /** The connection that carried it; the session keeps the first one it saw. */
    connection_id: z.uuid().optional(),
    /** The address the transport replies to; the session keeps the first one it saw. */
    lead_address: z.string().trim().min(1).max(320).optional(),
    /** Provider thread id, stored per channel on the session. */
    transport_ref: z.string().trim().min(1).max(300).optional(),
    /** Host send window; absent leaves the stored value unchanged. */
    reply_until: z.iso.datetime({ offset: true }).optional(),
    /** Host-app origin tags; stored only on the owned channel for now. */
    external: z.object({
      source: z.string().trim().min(1).max(60).optional(),
      channel: z.enum(['whatsapp', 'sms', 'email']).optional(),
    }).optional(),
  }).superRefine((input, ctx) => {
    // The owned channel has no transport: a thread ref only fits an external channel.
    if (input.channel === 'internal' && input.transport_ref !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['transport_ref'], message: 'the owned channel carries no transport_ref' });
    }
    // Host-app tags describe an internal conversation; the transport channels own theirs.
    if (input.channel !== 'internal' && input.external !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['external'], message: 'external tags only fit the owned channel' });
    }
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
    /** Defaults to the lead's last inbound message channel. */
    channel: MessageChannel.optional(),
  }),
  output: z.object({
    // Present on every stored reply; withheld: true only when nothing was stored.
    message_id: z.uuid().optional(),
    conversation_id: z.uuid(),
    withheld: z.literal(true).optional(),
  }),
} as const;

/** A transport receipt or a worker dispatch result. Only the delivery state machine writes it. */
export const messageDelivery = {
  name: 'message.delivery',
  input: z.object({
    message_id: z.uuid(),
    status: z.enum(['sent', 'delivered', 'read', 'failed']),
    transport_message_id: z.string().trim().min(1).max(300).optional(),
    error: z.string().trim().min(1).max(500).optional(),
  }),
  output: z.object({ message_id: z.uuid(), status: z.string() }),
} as const;
