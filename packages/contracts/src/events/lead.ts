import { z } from 'zod';
import { QualificationField } from '../commands/assistant.ts';
import { LeadSource } from '../common.ts';

export const leadIngestedV1 = {
  type: 'temari.lead.ingested.v1',
  data: z.object({
    lead_id: z.uuid(),
    source: LeadSource,
    source_ref: z.string().optional(),
  }),
} as const;

export const leadReinquiredV1 = {
  type: 'temari.lead.reinquired.v1',
  data: z.object({
    lead_id: z.uuid(),
    inquiry_id: z.uuid(),
    source: LeadSource,
    source_ref: z.string().optional(),
    conflict_lead_ids: z.array(z.uuid()),
  }),
} as const;

export const leadOptOutRequestedV1 = {
  type: 'temari.lead.opt_out_requested.v1',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
  }),
} as const;

export const leadOptedOutV1 = {
  type: 'temari.lead.opted_out.v1',
  data: z.object({
    lead_id: z.uuid(),
    by: z.enum(['user', 'api_key', 'assistant']),
  }),
} as const;

export const leadOptOutResolvedV1 = {
  type: 'temari.lead.opt_out_resolved.v1',
  data: z.object({ lead_id: z.uuid() }),
} as const;

export const leadQualifiedV1 = {
  type: 'temari.lead.qualified.v1',
  data: z.object({
    lead_id: z.uuid(),
    fields: z.array(QualificationField),
  }),
} as const;

export const leadHandedOffV1 = {
  type: 'temari.lead.handed_off.v1',
  data: z.object({
    lead_id: z.uuid(),
    reason: z.string().min(1).max(500),
  }),
} as const;

export const leadAssistantResumedV1 = {
  type: 'temari.lead.assistant_resumed.v1',
  data: z.object({ lead_id: z.uuid() }),
} as const;
