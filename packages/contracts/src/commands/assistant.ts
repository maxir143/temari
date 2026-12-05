import { z } from 'zod';
import { ModelSlot, SecretProvider } from '../common.ts';

export const QualificationFields = [
  'budget_min',
  'budget_max',
  'currency',
  'zone',
  'timing',
  'property_type',
] as const;
export const QualificationField = z.enum(QualificationFields);

export const qualificationFields = z.object({
  budget_min: z.int().min(0).optional(),
  budget_max: z.int().min(0).optional(),
  currency: z.enum(['MXN', 'EUR', 'USD']).optional(),
  zone: z.string().trim().max(200).optional(),
  timing: z.string().trim().max(200).optional(),
  property_type: z.string().trim().max(100).optional(),
});

export const leadQualify = {
  name: 'lead.qualify',
  input: qualificationFields.extend({ lead_id: z.uuid() }).refine(
    (value) => QualificationFields.some((field) => value[field] !== undefined),
    { message: 'at least one qualification field is required' },
  ),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadHandoff = {
  name: 'lead.handoff',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadAssistantResume = {
  name: 'lead.assistant_resume',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

/**
 * Internal: fence one assistant run per lead. The lease is reclaimed after its TTL,
 * so a crashed run never blocks the next one forever.
 */
export const leadAssistantClaim = {
  name: 'lead.assistant_claim',
  input: z.object({
    lead_id: z.uuid(),
    ttl_seconds: z.number().int().min(10).max(600).default(120),
  }),
  output: z.object({ run_id: z.uuid().nullable() }),
} as const;

/** Internal: hand the lead back only while this run still owns the lease. */
export const leadAssistantRelease = {
  name: 'lead.assistant_release',
  input: z.object({
    lead_id: z.uuid(),
    run_id: z.uuid(),
  }),
  output: z.object({ released: z.boolean() }),
} as const;

/** Internal: one row per model call. Prompts and replies are never part of the input. */
export const modelCallRecord = {
  name: 'model_call.record',
  input: z.object({
    lead_id: z.uuid().nullable().optional(),
    purpose: z.string().trim().min(1).max(100),
    model: z.string().trim().min(1).max(200),
    slot: ModelSlot.default('chat'),
    provider: SecretProvider.default('openai'),
    prompt_version: z.string().trim().min(1).max(100),
    input_tokens: z.int().min(0),
    output_tokens: z.int().min(0),
    latency_ms: z.int().min(0),
    outcome: z.enum(['ok', 'error']),
    // Status or code only, never a prompt or a reply.
    error: z.string().max(500).nullish(),
  }),
  output: z.object({ model_call_id: z.uuid() }),
} as const;
