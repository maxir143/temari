import { z } from 'zod';

/**
 * `internal` is the conversation entity Temari owns: the only channel that ships.
 * A transport (email, SMS, WhatsApp, phone) adapts over it later, so it is a value
 * here — never a branch in the agent.
 */
export const MessageChannel = z.enum(['internal', 'whatsapp', 'sms', 'email', 'voice']);
export type MessageChannel = z.infer<typeof MessageChannel>;

export const MessageStatus = z.enum([
  'queued', 'sent', 'delivered', 'read', 'failed', 'received',
]);
export type MessageStatus = z.infer<typeof MessageStatus>;

/**
 * A link to media the host owns; Temari stores the link and never fetches the file.
 * Captions and audio transcripts come from the host.
 */
export const MessageAttachment = z.strictObject({
  kind: z.enum(['image', 'audio', 'video', 'file']),
  url: z.url({ protocol: /^https$/ }).max(2000),
  mime: z.string().max(100).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  caption: z.string().trim().min(1).max(500).optional(),
  transcript: z.string().trim().min(1).max(4000).optional(),
});
export type MessageAttachment = z.infer<typeof MessageAttachment>;
export const MessageAttachments = z.array(MessageAttachment).max(10);
export type MessageAttachments = z.infer<typeof MessageAttachments>;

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
 * Where a channel reaches this lead: the normalized address it answers to and the
 * provider thread a reply must stay in. Captured when the inbound arrives, so a
 * later reply cannot borrow another channel's route.
 */
export const ChannelRoute = z.strictObject({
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
    voice: ChannelRouteStored.optional(),
  }).optional(),
});
export type ConversationMeta = z.infer<typeof ConversationMeta>;

