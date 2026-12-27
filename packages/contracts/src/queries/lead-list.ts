import { z } from 'zod';
import { Metadata, RefId, RefSource } from '../common.ts';
import { Actor } from '../actor.ts';
import { ConversationTag } from '../commands/conversation.ts';

export const MessageDirection = z.enum(['inbound', 'outbound']);
export const LeadStage = z.enum(['new', 'contacted', 'appointment', 'trash', 'discarded']);
export const AssistantState = z.enum(['active', 'paused', 'handoff', 'opted_out']);
export const Attention = z.enum(['handoff', 'opt_out_requested']);

export const LeadFields = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  stage: LeadStage,
  assistant_state: AssistantState,
  primary_phone: z.string().nullable(),
  primary_email: z.string().nullable(),
  ref_source: z.string().nullable(),
  ref_id: z.string().nullable(),
  updated_at: z.iso.datetime(),
  created_at: z.iso.datetime(),
});

export const leadList = {
  name: 'lead.list',
  description: 'Call to find leads by stage, assistant state, attention (handoff or opt_out_requested), tag, name or contact. Newest-updated first with the last message; ref_id requires ref_source.',
  input: z.object({
    stage: LeadStage.optional(),
    assistant_state: AssistantState.optional(),
    attention: Attention.optional(),
    tag: ConversationTag.optional(),
    q: z.string().trim().max(200).optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    include_metadata: z.boolean().optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }).refine(
    (value) => !value.ref_id || Boolean(value.ref_source),
    { message: 'ref_id requires ref_source', path: ['ref_id'] },
  ),
  output: z.object({
    items: z.array(LeadFields.extend({
      metadata: Metadata.optional(),
      tags: z.array(ConversationTag),
      last_message: z.object({
        body: z.string().max(200),
        direction: MessageDirection,
        actor_type: Actor.shape.type,
        created_at: z.iso.datetime(),
      }).nullable(),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
