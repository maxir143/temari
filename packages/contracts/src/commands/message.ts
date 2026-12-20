import { z } from 'zod';
import { MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';
import { MessageChannel } from '../message.ts';

// A transport may cap the body harder; the session's ConversationMeta owns that cap.
const body = z.string().trim().min(1).max(4000);

/** Inbound on the owned conversation. A transport resolves the lead before calling it. */
export const messageReceive = {
  name: 'message.receive',
  description: "Call when a lead or transport sends an inbound message. Stores it on the lead's session and ignores a retry with the same ref; opt-out words record a pending baja intent, not an opt-out.",
  input: withRefPair(z.object({
    lead_id: z.uuid(),
    body,
    channel: MessageChannel.default('internal'),
    /** Host or transport id; a retried delivery with the same ref stores nothing twice. */
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    /** The connection that carried it; the session keeps the first one it saw. */
    connection_id: z.uuid().optional(),
    /** The address the transport replies to; the session keeps the first one it saw. */
    lead_address: z.string().trim().min(1).max(320).optional(),
    /** Provider thread id, stored per channel on the session. */
    transport_ref: z.string().trim().min(1).max(300).optional(),
    /** Host send window; absent leaves the stored value unchanged. */
    reply_until: z.iso.datetime({ offset: true }).optional(),
    metadata: MetadataPatch.optional(),
  })).superRefine((input, ctx) => {
    // The owned channel has no transport: a thread ref only fits an external channel.
    if (input.channel === 'internal' && input.transport_ref !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['transport_ref'], message: 'the owned channel carries no transport_ref' });
    }
  }),
  output: z.object({ message_id: z.uuid(), conversation_id: z.uuid(), created: z.boolean() }),
} as const;

/** Outbound reply on the lead's session. Every channel queues it; delivery confirms it. */
export const messageReply = {
  name: 'message.reply',
  description: "Call to send an outbound reply to a lead. It is queued on the lead's last inbound channel and nothing is sent here; automated replies are withheld when the send window has closed.",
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

/** A transport receipt, worker dispatch result or host receipt for an internal reply. */
export const messageDelivery = {
  name: 'message.delivery',
  description: 'Call with a transport receipt or a host result for an internal message. Status only moves forward and failed is terminal; the first sent or delivered receipt moves a new lead to contacted.',
  input: withRefPair(z.object({
    message_id: z.uuid(),
    status: z.enum(['sent', 'delivered', 'read', 'failed']),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    error: z.string().trim().min(1).max(500).optional(),
  })),
  output: z.object({ message_id: z.uuid(), status: z.string() }),
} as const;
