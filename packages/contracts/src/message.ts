import { z } from 'zod';
import { Metadata, RefId, RefSource, withRefPair } from './common.ts';

/**
 * How the assistant writes. `chat` without a service is the conversation Temari
 * owns; email, voice and any chat service are carried by the host.
 */
export const MessageChannel = z.enum(['chat', 'email', 'voice']);
export type MessageChannel = z.infer<typeof MessageChannel>;

/** The host's own name for the app that carries a message; Temari only stores it. */
export const MessageService = z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/);
export type MessageService = z.infer<typeof MessageService>;

/** The pair key under which a session stores one channel's route. */
export function channelRouteKey(channel: MessageChannel, service?: string | null): string {
  return `${channel}:${service ?? ''}`;
}

export const MessageStatus = z.enum([
  'queued', 'sent', 'delivered', 'read', 'failed', 'received',
]);
export type MessageStatus = z.infer<typeof MessageStatus>;

/**
 * Why our code sent an outbound message; null for a human send, an inbound or a
 * logged message. The host picks its template from it.
 */
export const MessageCategory = z.enum([
  'first_contact', 'reply', 'follow_up', 'visit_reminder', 'rebook', 'handoff', 'email',
]);
export type MessageCategory = z.infer<typeof MessageCategory>;

/** UTF-8 byte length of the serialized link metadata; cap is 2 KB per link. */
const mediaMetadataFits = (value: Record<string, unknown>) => {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length <= 2048;
  } catch {
    return false;
  }
};

const MediaLinkMetadata = Metadata.refine(mediaMetadataFits, { message: 'metadata exceeds 2 KB' });

export const MEDIA_TYPES = ['image', 'video', 'audio', 'web_page', 'file'] as const;
export const MediaType = z.enum(MEDIA_TYPES);
export type MediaType = z.infer<typeof MediaType>;

const mediaLinkFields = {
  type: MediaType,
  text: z.string().trim().min(1).max(4000).optional(),
  metadata: MediaLinkMetadata.optional(),
};

/**
 * A link to media the host owns; Temari stores the link and never fetches the file.
 * The text says what the link is; the host's metadata stays out of the model.
 * Property media and outbound links stay https only.
 */
export const MediaLink = z.strictObject({
  ...mediaLinkFields,
  url: z.url({ protocol: /^https$/ }).max(2000),
});
export type MediaLink = z.infer<typeof MediaLink>;
export const MediaLinks = z.array(MediaLink).max(10);
export type MediaLinks = z.infer<typeof MediaLinks>;

/**
 * Inbound links (receive, log, lead.messages, the received event): the host may keep
 * lead files on a private network without TLS; the deployer owns that choice.
 */
export const LeadMediaLink = z.strictObject({
  ...mediaLinkFields,
  url: z.url({ protocol: /^https?$/ }).max(2000),
});
export type LeadMediaLink = z.infer<typeof LeadMediaLink>;
export const LeadMediaLinks = z.array(LeadMediaLink).max(10);
export type LeadMediaLinks = z.infer<typeof LeadMediaLinks>;

/** What the assistant reads on a property brief: the link without its metadata. */
export const MediaLinkBrief = z.strictObject({
  type: MediaType,
  url: z.url({ protocol: /^https$/ }).max(2000),
  text: z.string().trim().min(1).max(4000).optional(),
});
export type MediaLinkBrief = z.infer<typeof MediaLinkBrief>;

/**
 * The message this one answers. A host may send it before the target arrives, so a
 * Temari id is not checked here; `text` is the host's copy of the quoted text.
 */
export const ReplyTo = z.strictObject({
  message_id: z.uuid().optional(),
  ref_source: RefSource.optional(),
  ref_id: RefId.optional(),
  text: z.string().trim().min(1).max(4000).optional(),
}).refine(
  (value) => (value.ref_source === undefined) === (value.ref_id === undefined),
  { message: 'ref_source and ref_id must be sent together', path: ['ref_id'] },
).refine(
  (value) => value.message_id === undefined || value.ref_source === undefined,
  { message: 'message_id and a ref pair cannot be sent together', path: ['message_id'] },
).refine(
  (value) => value.message_id !== undefined || value.ref_source !== undefined || value.text !== undefined,
  { message: 'reply_to needs message_id, a ref pair or text', path: ['text'] },
);
export type ReplyTo = z.infer<typeof ReplyTo>;

/** Exactly one of a Temari message id or the host's ref pair names a message. */
export function withMessageTarget<T extends z.ZodType<{ message_id?: string; ref_source?: string; ref_id?: string }>>(schema: T) {
  return withRefPair(schema).refine(
    (value) => (value.message_id === undefined) !== (value.ref_source === undefined),
    { message: 'exactly one of message_id or ref_source + ref_id is required', path: ['message_id'] },
  );
}

/** An older text of a message, kept when an edit replaced it. */
export const MessageVersion = z.strictObject({ body: z.string(), at: z.iso.datetime() });
export type MessageVersion = z.infer<typeof MessageVersion>;

/** The lead's reaction on a message: the full current set of emojis, with when it was set. */
export const MessageReaction = z.strictObject({ emojis: z.array(z.string()), at: z.iso.datetime() });
export type MessageReaction = z.infer<typeof MessageReaction>;

/** Channel receipts: email needs the subject, Message-ID and thread for replies. */
export const MessageMeta = z.strictObject({
  subject: z.string().max(300).optional(),
  message_id_header: z.string().max(300).optional(),
  thread_id: z.string().max(200).optional(),
  // Threading key for the assistant's reply dedupe.
  reply_to_message_id: z.uuid().optional(),
  /** The message this one answers, as the host sent it. */
  reply_to: ReplyTo.optional(),
  /** Times the assistant offered in this reply, in the order offered. */
  offered_times: z.array(z.iso.datetime({ offset: true })).min(1).max(5).optional(),
  template_vars: z.record(z.string(), z.string()).optional(),
});
export type MessageMeta = z.infer<typeof MessageMeta>;

/**
 * Where a channel + service reaches this lead: the address it answers to and the
 * provider thread a reply must stay in. Captured when the inbound arrives, so a
 * later reply cannot borrow another channel's route.
 */
export const ChannelRoute = z.strictObject({
  address: z.string().max(320).nullable(),
  transport_ref: z.string().max(300).nullable(),
});
export type ChannelRoute = z.infer<typeof ChannelRoute>;

/**
 * What a transport imposes on one session: body cap, delivery latency, and the
 * provider-side thread id. The message body and the agent stay transport-free.
 */
export const ConversationMeta = z.strictObject({
  max_body_chars: z.int().min(1).max(10_000).optional(),
  /** True when a reply is not a round trip (mail, SMS): a turn must not wait on it. */
  async_delivery: z.boolean().optional(),
  transport_ref: z.string().max(300).optional(),
  /** One inbound route per channel + service pair, keyed with `channelRouteKey`. */
  transport: z.record(z.string(), ChannelRoute).optional(),
});
export type ConversationMeta = z.infer<typeof ConversationMeta>;

