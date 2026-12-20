import { z } from 'zod';
import { LeadSource } from '../common.ts';

export const leadIngest = {
  name: 'lead.ingest',
  input: z.object({
    name: z.string().trim().max(200).optional(),
    contacts: z
      .array(
        z.object({
          kind: z.enum(['phone', 'email']),
          value: z.string().trim().min(1).max(254),
          label: z.string().trim().min(1).max(40).optional(),
        }),
      )
      .min(1)
      .max(10),
    source: LeadSource,
    source_ref: z.string().max(200).optional(),
    external: z.object({
      source: z.string().trim().min(1).max(60),
      external_id: z.string().trim().min(1).max(200),
    }).optional(),
    inbound_record_id: z.uuid().optional(),
    consent: z
      .object({
        marketing: z.boolean().optional(),
        whatsapp: z.boolean().optional(),
      })
      .optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
    context: z.string().trim().min(1).max(4000).optional().describe(
      'Free text from the host (listing, price, URL, what the visitor saw), rendered to the assistant as data.',
    ),
    /** Host send window; absent leaves the stored value unchanged. */
    reply_until: z.iso.datetime({ offset: true }).optional(),
  }),
  output: z.object({ lead_id: z.uuid(), created: z.boolean() }),
} as const;

export const leadTrash = {
  name: 'lead.trash',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadDiscard = {
  name: 'lead.discard',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadReopen = {
  name: 'lead.reopen',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;
