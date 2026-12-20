import { z } from 'zod';
import { ModelSlot, OperationType, SecretProvider } from '../common.ts';
import { PropertyKind, PropertyUse, subtypeAllowed, PROPERTY_SUBTYPES } from '../property-shape.ts';

export const QualificationFields = [
  'budget_min',
  'budget_max',
  'currency',
  'zone',
  'timing',
  'property_type',
  'operation',
  'kind',
  'subtype',
  'use',
  'bedrooms_min',
  'bathrooms_min',
] as const;
export const QualificationField = z.enum(QualificationFields);

export const qualificationFields = z.object({
  budget_min: z.int().min(0).optional(),
  budget_max: z.int().min(0).optional(),
  currency: z.enum(['MXN', 'EUR', 'USD']).optional(),
  zone: z.string().trim().max(200).optional(),
  timing: z.string().trim().max(200).optional(),
  property_type: z.string().trim().max(100).optional(),
  operation: OperationType.optional(),
  kind: PropertyKind.optional(),
  subtype: z.string().trim().min(1).max(60).refine(
    (subtype) => Object.values(PROPERTY_SUBTYPES).some((list) => (list as readonly string[]).includes(subtype)),
    { message: 'unknown subtype' },
  ).optional(),
  use: PropertyUse.optional(),
  bedrooms_min: z.int().min(0).max(20).optional(),
  bathrooms_min: z.int().min(0).max(20).optional(),
});

/** If both kind and subtype are set, the subtype must belong to that kind's list. */
const kindSubtypeRefine = (value: { kind?: PropertyKind; subtype?: string }, ctx: z.RefinementCtx) => {
  if (value.kind !== undefined && value.subtype !== undefined && !subtypeAllowed(value.kind, value.subtype)) {
    ctx.addIssue({ code: 'custom', message: `subtype ${value.subtype} is not allowed for kind ${value.kind}`, path: ['subtype'] });
  }
};

export const leadQualify = {
  name: 'lead.qualify',
  description: 'Call to record budget, zone, timing or property criteria learned about a lead. Only supplied fields are merged into qualification, which stays separate from lead stage.',
  input: qualificationFields.extend({ lead_id: z.uuid() }).superRefine(kindSubtypeRefine).refine(
    (value) => QualificationFields.some((field) => value[field] !== undefined),
    { message: 'at least one qualification field is required' },
  ),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const leadHandoff = {
  name: 'lead.handoff',
  description: 'Call when a human must take over a lead conversation, for example on price negotiation. Sets assistant state to handoff; a repeated handoff emits no event.',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const AssistantDuePurpose = z.enum(['first_contact', 'follow_up', 'visit_reminder', 'rebook']);
export type AssistantDuePurpose = z.infer<typeof AssistantDuePurpose>;

export const assistantSchedule = {
  name: 'assistant.schedule',
  description: 'Call to queue a future assistant due event for a lead: first contact, follow-up, visit reminder or rebook. System actors only; `at` decides when it becomes available.',
  input: z.object({
    lead_id: z.uuid(),
    purpose: AssistantDuePurpose,
    step: z.int().min(0),
    activity_id: z.uuid().optional(),
    silence_from: z.iso.datetime({ offset: true }).optional(),
    after_message_id: z.uuid().optional(),
    /** Per-lead first-contact override carried through quiet-hours deferral. */
    first_contact: z.boolean().optional(),
    at: z.iso.datetime({ offset: true }),
  }),
  output: z.object({ scheduled_at: z.iso.datetime({ offset: true }) }),
} as const;

export const leadAssistantResume = {
  name: 'lead.assistant_resume',
  description: 'Call to give a paused or handed-off lead back to the assistant. An already active lead is a no-op; an opted-out lead can only return through lead.opt_in.',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

/**
 * Internal: fence one assistant run per lead. The lease is reclaimed after its TTL,
 * so a crashed run never blocks the next one forever.
 */
export const leadAssistantClaim = {
  name: 'lead.assistant_claim',
  description: 'Internal: fence one assistant run per lead with a lease. A second claimant gets a null run id while the lease lives; it expires after the TTL so a crashed run cannot block later ones.',
  input: z.object({
    lead_id: z.uuid(),
    ttl_seconds: z.number().int().min(10).max(600).default(120),
  }),
  output: z.object({ run_id: z.uuid().nullable() }),
} as const;

/** Internal: hand the lead back only while this run still owns the lease. */
export const leadAssistantRelease = {
  name: 'lead.assistant_release',
  description: 'Internal: release a claimed assistant lease when the run ends. The release is fenced by run id, so a stale run cannot free a newer one.',
  input: z.object({
    lead_id: z.uuid(),
    run_id: z.uuid(),
  }),
  output: z.object({ released: z.boolean() }),
} as const;

/** Internal: one row per model call. Prompts and replies are never part of the input. */
export const modelCallRecord = {
  name: 'model_call.record',
  description: 'Call to log one LLM call with provider, model, slot, token counts and latency. Prompts and replies are never stored; use usage summaries for aggregates.',
  input: z.object({
    lead_id: z.uuid().nullable().optional(),
    purpose: z.string().trim().min(1).max(100),
    model: z.string().trim().min(1).max(200),
    slot: ModelSlot.default('chat'),
    provider: SecretProvider.default('openai'),
    prompt_version: z.string().trim().min(1).max(100),
    input_tokens: z.int().min(0),
    output_tokens: z.int().min(0),
    cache_read_tokens: z.int().min(0).default(0),
    cache_write_tokens: z.int().min(0).default(0),
    reasoning_tokens: z.int().min(0).default(0),
    latency_ms: z.int().min(0),
    outcome: z.enum(['ok', 'error']),
    // Status or code only, never a prompt or a reply.
    error: z.string().max(500).nullish(),
  }),
  output: z.object({ model_call_id: z.uuid() }),
} as const;
