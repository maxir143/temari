import { z } from 'zod';
import { Actor } from '../actor.ts';
import { Metadata } from '../common.ts';
import { LeadMediaLinks, MessageCategory, MessageChannel, MessageService } from '../message.ts';

export const leadMessages = {
  name: 'lead.messages',
  description: 'Call to read a lead\'s conversations and messages. Newest first; search matches body text and since keeps only messages at or after that time, the assistant\'s cutover mark.',
  input: z.object({
    lead_id: z.uuid(),
    channel: MessageChannel.optional(),
    service: MessageService.optional(),
    // Substring match on the body; the gin trgm index serves it.
    search: z.string().trim().min(1).max(200).optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
    // The assistant's cutover mark: the tools cannot read past it.
    since: z.iso.datetime().optional(),
    include_metadata: z.boolean().optional(),
  }),
  output: z.object({
    conversations: z.array(z.object({
      id: z.uuid(),
      channel: z.string(),
      service: z.string().nullable(),
      address: z.string().nullable(),
      last_inbound_at: z.iso.datetime().nullable(),
    })),
    messages: z.array(z.object({
      id: z.uuid(),
      conversation_id: z.uuid(),
      direction: z.enum(['inbound', 'outbound']),
      body: z.string(),
      status: z.string(),
      channel: z.string(),
      service: z.string().nullable(),
      attachments: LeadMediaLinks,
      logged: z.boolean(),
      category: MessageCategory.nullable(),
      actor_type: Actor.shape.type.optional(),
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
      metadata: Metadata.optional(),
      created_at: z.iso.datetime(),
      /** 1 for a message never edited; each edit adds one. */
      version: z.int().min(1),
      /** The replaced texts, oldest first; `body` is the newest one. */
      previous_versions: z.array(z.object({ body: z.string(), at: z.iso.datetime() })),
      reaction: z.object({ emojis: z.array(z.string()), at: z.iso.datetime() }).nullable(),
      /** Set when the lead deleted the message; its text is still returned. */
      deleted_at: z.iso.datetime().nullable(),
      /** The message this one answers, resolved at read time; text is its current body. */
      reply_to: z.object({
        message_id: z.uuid().nullable(),
        ref_source: z.string().nullable(),
        ref_id: z.string().nullable(),
        text: z.string().nullable(),
      }).nullable(),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
