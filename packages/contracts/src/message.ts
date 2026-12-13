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
});
export type MessageMeta = z.infer<typeof MessageMeta>;

/**
 * What a transport imposes on one session: body cap, delivery latency, and the
 * provider-side thread id. The message body and the agent stay transport-free.
 */
export const ConversationMeta = z.strictObject({
  max_body_chars: z.int().min(1).max(10_000).optional(),
  /** True when a reply is not a round trip (mail, SMS): a turn must not wait on it. */
  async_delivery: z.boolean().optional(),
  transport_ref: z.string().max(300).optional(),
  /**
   * Provider thread per channel, so one session can carry several transports.
   * shortcut: transport[channel] only holds the provider thread ref, upgrade when a channel needs more.
   */
  transport: z.strictObject({
    whatsapp: z.string().max(300).optional(),
    sms: z.string().max(300).optional(),
    email: z.string().max(300).optional(),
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
