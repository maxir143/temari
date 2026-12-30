import { z } from 'zod';
import { MetadataPatch, RefId, RefSource, withRefPair } from '../common.ts';
import {
  LeadMediaLink, LeadMediaLinks, MediaLinks, MessageChannel, MessageService, ReplyTo, withMessageTarget,
} from '../message.ts';

// A transport may cap the body harder; the session's ConversationMeta owns that cap.
const body = z.string().trim().min(1).max(4000);

/** Inbound on the lead's session. A host resolves the lead before calling it. */
export const messageReceive = {
  name: 'message.receive',
  description: "Call when a lead's message reaches the host. Stores it on the lead's session with its channel and service and ignores a retry with the same ref; opt-out words record a pending baja intent, not an opt-out.",
  input: withRefPair(z.object({
    lead_id: z.uuid(),
    body: body.optional(),
    attachments: LeadMediaLinks.optional(),
    channel: MessageChannel.default('chat'),
    /** The host's app that carries the message; absent is Temari's own chat. */
    service: MessageService.optional(),
    /** Host id; a retried delivery with the same ref stores nothing twice. */
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    /** The address the host replies to; the session keeps the first one it saw. */
    lead_address: z.string().trim().min(1).max(320).optional(),
    /** Provider thread id, stored per channel and service pair on the session. */
    transport_ref: z.string().trim().min(1).max(300).optional(),
    /** Host send window; absent leaves the stored value unchanged. */
    reply_until: z.iso.datetime({ offset: true }).optional(),
    /** The message this one answers; an unknown target is stored, never refused. */
    reply_to: ReplyTo.optional(),
    metadata: MetadataPatch.optional(),
  })).superRefine((input, ctx) => {
    // Temari's owned chat has no transport: a thread ref only fits a service.
    if (input.channel === 'chat' && input.service === undefined && input.transport_ref !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['transport_ref'], message: 'chat without a service carries no transport_ref' });
    }
  }).refine(
    (input) => input.body !== undefined || (input.attachments?.length ?? 0) > 0,
    { message: 'body or at least one media link is required', path: ['body'] },
  ),
  output: z.object({ message_id: z.uuid(), conversation_id: z.uuid(), created: z.boolean() }),
} as const;

/** A past message the host already sent or received outside this API: context only. */
export const messageLog = {
  name: 'message.log',
  description: 'Call to record a message the host already sent or received outside this API, such as an email a broker sent by hand. It is context for the assistant: nothing is delivered, no reply runs and the lead stage does not move.',
  input: withRefPair(z.object({
    lead_id: z.uuid(),
    direction: z.enum(['inbound', 'outbound']),
    channel: MessageChannel,
    service: MessageService.optional(),
    body: body.optional(),
    attachments: LeadMediaLinks.optional(),
    occurred_at: z.iso.datetime({ offset: true }),
    subject: z.string().max(300).optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    /** The message this one answers; an unknown target is stored, never refused. */
    reply_to: ReplyTo.optional(),
    metadata: MetadataPatch.optional(),
  })).refine(
    (input) => input.body !== undefined || (input.attachments?.length ?? 0) > 0,
    { message: 'body or at least one media link is required', path: ['body'] },
  ),
  output: z.object({
    message_id: z.uuid(),
    conversation_id: z.uuid(),
    created: z.boolean(),
  }),
} as const;

/** Outbound reply on the lead's session. Every channel queues it; the host delivers it. */
export const messageReply = {
  name: 'message.reply',
  description: "Call to send an outbound reply to a lead. It is queued on the lead's last inbound channel and service pair and nothing is sent here; automated replies are withheld when the send window has closed.",
  input: z.object({
    lead_id: z.uuid(),
    body: body.optional(),
    attachments: MediaLinks.optional(),
    reply_to_message_id: z.uuid().optional(),
    /** Defaults to the lead's last inbound message channel. */
    channel: MessageChannel.optional(),
    /** Defaults to the lead's last inbound message service. */
    service: MessageService.optional(),
  }).refine(
    (input) => input.body !== undefined || (input.attachments?.length ?? 0) > 0,
    { message: 'body or at least one media link is required', path: ['body'] },
  ),
  output: z.object({
    // Present on every stored reply; withheld: true only when nothing was stored.
    message_id: z.uuid().optional(),
    conversation_id: z.uuid(),
    withheld: z.literal(true).optional(),
  }),
} as const;

/** Sends an email to the lead's known address from any session channel. */
export const messageSendEmail = {
  name: 'message.send_email',
  description: "Call to send an email to the lead's email address using the most recently used email route, even on another channel or service. It is queued for the host to deliver; automated sends are withheld when the send window has closed.",
  input: z.object({
    lead_id: z.uuid(),
    subject: z.string().trim().min(1).max(200),
    body,
  }),
  output: z.object({
    // Present on every stored email; withheld: true only when nothing was stored.
    message_id: z.uuid().optional(),
    conversation_id: z.uuid(),
    withheld: z.literal(true).optional(),
  }),
} as const;

/** Records what one media link on a stored message is, without fetching the link. */
export const messageMediaDescribe = {
  name: 'message.media_describe',
  description: 'Call to set the text of one media link on a stored message without fetching it. Unknown message or url is not_found; api_key and operator overwrite, while the assistant only fills a link without text.',
  input: z.object({
    message_id: z.uuid(),
    url: LeadMediaLink.shape.url,
    text: z.string().trim().min(1).max(4000),
  }),
  output: z.object({ message_id: z.uuid() }),
} as const;

/** A host receipt for any outbound message. */
export const messageDelivery = {
  name: 'message.delivery',
  description: 'Call with a host receipt for an outbound message. Status only moves forward and failed is terminal; the first sent, delivered or read receipt moves a new lead to contacted.',
  input: withRefPair(z.object({
    message_id: z.uuid(),
    status: z.enum(['sent', 'delivered', 'read', 'failed']),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    error: z.string().trim().min(1).max(500).optional(),
  })),
  output: z.object({ message_id: z.uuid(), status: z.string() }),
} as const;

/** A host edit of a stored message: a new version, never an overwrite. */
export const messageEdit = {
  name: 'message.edit',
  description: 'Call when a message was edited on the host. Keeps the replaced text as an older version and makes the new body the current one; a same body, an older occurred_at or an unknown message changes nothing.',
  input: withMessageTarget(z.object({
    message_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    body,
    occurred_at: z.iso.datetime({ offset: true }).optional(),
  })),
  output: z.object({
    message_id: z.uuid(),
    /** The newest version number after the call: 1 for a message never edited. */
    version: z.int().min(1),
    edited: z.boolean(),
  }),
} as const;

/** A host delete of a stored message: a mark only, the text and its versions stay stored. */
export const messageDelete = {
  name: 'message.delete',
  description: 'Call when a message was deleted on the host. Marks the message as deleted once and keeps its text; the assistant reads it as deleted and it no longer needs an answer. A message already deleted, or an unknown one, changes nothing.',
  input: withMessageTarget(z.object({
    message_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    occurred_at: z.iso.datetime({ offset: true }).optional(),
  })),
  output: z.object({
    message_id: z.uuid(),
    /** False when the message was already deleted: nothing was written. */
    deleted: z.boolean(),
  }),
} as const;

/** A host reaction on a stored message: the full current set of emojis for the message. */
export const messageReact = {
  name: 'message.react',
  description: 'Call when a reaction changes on a stored message. The emojis are the full current set; an empty list clears it. A reaction never starts a reply or moves the lead.',
  input: withMessageTarget(z.object({
    message_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    emojis: z.array(z.emoji().max(32)).max(10),
    occurred_at: z.iso.datetime({ offset: true }).optional(),
  })),
  output: z.object({
    message_id: z.uuid(),
    /** False when a newer reaction set is already stored. */
    applied: z.boolean(),
  }),
} as const;

/** Optional host signal that the lead is still writing on the channel; lasts 10 seconds. */
export const messageTyping = {
  name: 'message.typing',
  description: "Reports that a lead is typing, recording or stopped on the host's channel; a signal lasts 10 seconds and stopped clears it at once. Unknown sessions still succeed.",
  input: z.object({
    lead_id: z.uuid(),
    state: z.enum(['typing', 'recording', 'stopped']),
  }),
  output: z.object({}),
} as const;
