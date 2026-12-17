import { z } from 'zod';

/**
 * `internal` is the conversation entity Temari owns: the only channel that ships.
 * A transport (email, SMS, WhatsApp, phone) adapts over it later, so it is a value
 * here — never a branch in the agent.
 */
export const MessageChannel = z.enum(['internal', 'whatsapp', 'sms', 'email']);
export type MessageChannel = z.infer<typeof MessageChannel>;

export const MessageStatus = z.enum([
  'queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'received',
]);
export type MessageStatus = z.infer<typeof MessageStatus>;

/** Channel receipts: email needs the subject, Message-ID and thread for replies. */
export const MessageMeta = z.strictObject({
  subject: z.string().max(300).optional(),
  message_id_header: z.string().max(300).optional(),
  thread_id: z.string().max(200).optional(),
  // Threading key for the assistant's reply dedupe.
  reply_to_message_id: z.uuid().optional(),
  template_vars: z.record(z.string(), z.string()).optional(),
  // Host-app origin tags, stored now so explicit channel rules can apply later.
  external_source: z.string().trim().min(1).max(60).optional(),
  external_channel: z.enum(['whatsapp', 'sms', 'email']).optional(),
});
export type MessageMeta = z.infer<typeof MessageMeta>;

/**
 * Where a channel reaches this lead: the connection that carries it, the normalized
 * address it answers to, and the provider thread a reply must stay in. Captured when
 * the inbound arrives, so a later reply cannot borrow another channel's connection.
 */
export const ChannelRoute = z.strictObject({
  connection_id: z.uuid().nullable(),
  address: z.string().max(320).nullable(),
  transport_ref: z.string().max(300).nullable(),
});
export type ChannelRoute = z.infer<typeof ChannelRoute>;

/** A stored route: the old shape was the bare provider thread ref. */
export const ChannelRouteStored = z.union([z.string().max(300), ChannelRoute]);
export type ChannelRouteStored = z.infer<typeof ChannelRouteStored>;

/**
 * What a transport imposes on one session: body cap, delivery latency, and the
 * provider-side thread id. The message body and the agent stay transport-free.
 */
export const ConversationMeta = z.strictObject({
  max_body_chars: z.int().min(1).max(10_000).optional(),
  /** True when a reply is not a round trip (mail, SMS): a turn must not wait on it. */
  async_delivery: z.boolean().optional(),
  transport_ref: z.string().max(300).optional(),
  /** One inbound route per channel, so one session can carry several transports. */
  transport: z.strictObject({
    whatsapp: ChannelRouteStored.optional(),
    sms: ChannelRouteStored.optional(),
    email: ChannelRouteStored.optional(),
  }).optional(),
});
export type ConversationMeta = z.infer<typeof ConversationMeta>;

/**
 * One inbound message after the transport translated it: the neutral shape
 * `message.receive` needs, plus the address the transport knows instead of a lead id.
 */
export const InboundMessage = z.strictObject({
  channel: MessageChannel,
  from_address: z.string().trim().min(1).max(320),
  body: z.string().trim().min(1).max(4000),
  transport_message_id: z.string().trim().min(1).max(300).optional(),
  transport_ref: z.string().trim().min(1).max(300).optional(),
});
export type InboundMessage = z.infer<typeof InboundMessage>;
