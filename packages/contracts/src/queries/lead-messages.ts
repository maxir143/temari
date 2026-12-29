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
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
