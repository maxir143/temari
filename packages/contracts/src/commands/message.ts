import { z } from 'zod';

export const MessageChannel = z.enum(['whatsapp', 'sms', 'email']);
export type MessageChannel = z.infer<typeof MessageChannel>;

export const MessageStatus = z.enum(['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'received']);
export type MessageStatus = z.infer<typeof MessageStatus>;

/** Channel receipts: email needs the subject, Message-ID and thread for replies. */
export const MessageMeta = z.strictObject({
  subject: z.string().max(300).optional(),
  message_id_header: z.string().max(300).optional(),
  thread_id: z.string().max(200).optional(),
  // Microsoft Graph id of the last inbound, used by /messages/{id}/reply.
  graph_message_id: z.string().max(200).optional(),
  // Threading key for the assistant's reply dedupe.
  reply_to_message_id: z.uuid().optional(),
  template_vars: z.record(z.string(), z.string()).optional(),
});
export type MessageMeta = z.infer<typeof MessageMeta>;

export const messageSend = {
  name: 'message.send',
  input: z.object({
    lead_id: z.uuid(),
    channel: MessageChannel,
    connection_id: z.uuid(),
    to: z.string().trim().min(1).max(254).optional(),
    body: z.string().max(10_000).optional(),
    template_key: z.string().trim().min(1).max(100).optional(),
    template_vars: z.record(z.string(), z.string()).optional(),
    meta: MessageMeta.optional(),
  }),
  output: z.object({ message_id: z.uuid() }),
} as const;

export const messageDispatch = {
  name: 'message.dispatch',
  input: z.object({ message_id: z.uuid() }),
  output: z.object({ claimed: z.boolean() }),
} as const;

export const messageRequeue = {
  name: 'message.requeue',
  input: z.object({ message_id: z.uuid() }),
  output: z.object({ requeued: z.boolean() }),
} as const;

export const messageRetry = {
  name: 'message.retry',
  input: z.object({ message_id: z.uuid() }),
  output: z.object({ retried: z.boolean() }),
} as const;

export const messageReceive = {
  name: 'message.receive',
  input: z.object({
    connection_id: z.uuid(),
    channel: MessageChannel,
    from: z.string().trim().min(1).max(254),
    body: z.string().max(10_000),
    provider_message_id: z.string().trim().min(1).max(200),
    received_at: z.iso.datetime(),
    meta: MessageMeta.optional(),
  }),
  output: z.object({ message_id: z.uuid(), duplicate: z.boolean() }),
} as const;

/**
 * A human operator in the panel plays the lead on a reserved test contact.
 * Agent and assistant use the same command/outbox path as real inbound messages.
 */
export const messageReceiveSimulated = {
  name: 'message.receive_simulated',
  input: z.object({
    lead_id: z.uuid(),
    channel: MessageChannel,
    body: z.string().max(10_000),
  }),
  output: z.object({ message_id: z.uuid(), duplicate: z.boolean() }),
} as const;

export const messageStatus = {
  name: 'message.status',
  input: z
    .object({
      message_id: z.uuid().optional(),
      conversation_id: z.uuid().optional(),
      provider_message_id: z.string().trim().min(1).max(200).optional(),
      status: MessageStatus,
      error: z.string().max(500).optional(),
      /** Apply only while the message still has this status; otherwise change nothing. */
      expected_from: MessageStatus.optional(),
    })
    .refine(
      (value) => {
        const byId = value.message_id !== undefined;
        const byProvider =
          value.conversation_id !== undefined && value.provider_message_id !== undefined;
        // With message_id, provider_message_id is an optional value to set, not a lookup key.
        return byId !== byProvider;
      },
      { message: 'exactly one message_id or conversation_id + provider_message_id is required' },
    ),
  output: z.object({ message_id: z.uuid(), status: MessageStatus }),
} as const;
