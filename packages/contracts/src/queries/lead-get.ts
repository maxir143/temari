import { z } from 'zod';
import { Language, Metadata, PropertyTag, RefId, RefSource } from '../common.ts';
import { ConversationTag } from '../commands/conversation.ts';
import { LeadFields } from './lead-list.ts';

export const leadGet = {
  name: 'lead.get',
  description: 'Call to inspect one lead by id or Ref. Includes contacts, refs, the 20 newest inquiries and logged calls, the 10 newest interests, open questions, upcoming visits, listening state and the handoff note; opt_out_requested flags a baja intent.',
  input: z.object({
    lead_id: z.uuid().optional(),
    ref_source: RefSource.optional(),
    ref_id: RefId.optional(),
    include_metadata: z.boolean().optional(),
  }).refine((value) => {
    const hasRef = value.ref_source !== undefined || value.ref_id !== undefined;
    return (value.lead_id !== undefined) !== hasRef
      && (value.ref_source !== undefined) === (value.ref_id !== undefined);
  }, { message: 'exactly one of lead_id or ref_source + ref_id is required' }),
  output: z.object({
    ...LeadFields.shape,
    playbook: z.string(),
    agent_name: z.string().nullable(),
    anchor_property_id: z.uuid().nullable(),
    language: Language.nullable(),
    timezone: z.string().nullable(),
    scope: z.object({
      tags: z.array(PropertyTag),
      property_id: z.uuid().nullable(),
    }),
    metadata: Metadata.optional(),
    opt_out_requested: z.boolean(),
    listening: z.boolean(),
    handoff_note: z.object({
      text: z.string(),
      at: z.iso.datetime(),
    }).nullable(),
    tags: z.array(ConversationTag),
    external_refs: z.array(z.object({
      ref_source: z.string(),
      ref_id: z.string(),
      created_at: z.iso.datetime(),
    })),
    contacts: z.array(z.object({
      id: z.uuid(),
      kind: z.enum(['phone', 'email']),
      value: z.string(),
      label: z.string().nullable(),
      is_primary: z.boolean(),
      created_at: z.iso.datetime(),
    })),
    qualification: z.record(z.string(), z.unknown()).nullable(),
    inquiries: z.array(z.object({
      id: z.uuid(),
      source: z.string(),
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
      metadata: Metadata.optional(),
      created_at: z.iso.datetime(),
    })),
    appointments: z.array(z.object({
      id: z.uuid(),
      status: z.literal('scheduled'),
      starts_at: z.iso.datetime(),
      ends_at: z.iso.datetime().nullable(),
      property_id: z.uuid().nullable(),
      property_name: z.string().nullable(),
      note: z.string().nullable(),
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
    })),
    interests: z.array(z.object({
      property_id: z.uuid(),
      name: z.string(),
      interested_at: z.iso.datetime().nullable(),
      offered_at: z.iso.datetime().nullable(),
    })),
    questions: z.array(z.object({
      question_id: z.uuid(),
      message_id: z.uuid(),
      property_id: z.uuid().nullable(),
      missing: z.string(),
      created_at: z.iso.datetime(),
      answer: z.string().nullable(),
      answered_at: z.iso.datetime().nullable(),
      handed_off_at: z.iso.datetime().nullable(),
    })),
    calls: z.array(z.object({
      activity_id: z.uuid(),
      started_at: z.iso.datetime(),
      ended_at: z.iso.datetime().nullable(),
      duration_seconds: z.number().int().nullable(),
      direction: z.enum(['inbound', 'outbound']).nullable(),
      performed_by: z.string().nullable(),
      note: z.string().nullable(),
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
    })),
  }),
} as const;
