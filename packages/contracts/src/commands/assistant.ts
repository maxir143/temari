import { z } from 'zod';
import { OperationType } from '../common.ts';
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
export const kindSubtypeRefine = (value: { kind?: PropertyKind; subtype?: string }, ctx: z.RefinementCtx) => {
  if (value.kind !== undefined && value.subtype !== undefined && !subtypeAllowed(value.kind, value.subtype)) {
    ctx.addIssue({ code: 'custom', message: `subtype ${value.subtype} is not allowed for kind ${value.kind}`, path: ['subtype'] });
  }
};

/** Qualification fields with the same checks lead.qualify applies, without lead_id. */
export const qualificationPatch = qualificationFields.superRefine(kindSubtypeRefine).refine(
  (value) => QualificationFields.some((field) => value[field] !== undefined),
  { message: 'at least one qualification field is required' },
);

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
  description: 'Call when a human must take over a lead conversation, for example on price negotiation or a clear complaint. Sets assistant state to handoff; a repeated assistant handoff with a note emits a repeat event and stores the note.',
  input: z.object({
    lead_id: z.uuid(),
    reason: z.string().trim().min(1).max(500),
    note: z.string().trim().min(1).max(1000).optional(),
  }),
  output: z.object({ lead_id: z.uuid() }),
} as const;

export const AssistantDuePurpose = z.enum(['first_contact', 'follow_up', 'visit_reminder', 'rebook', 'handoff_check']);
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
    /** The visit's starts_at for purpose visit_reminder; carried through deferral. */
    starts_at: z.iso.datetime({ offset: true }).optional(),
    /** The handoff time and reason for purpose handoff_check; carried through to the due event. */
    handed_off_at: z.iso.datetime({ offset: true }).optional(),
    handoff_reason: z.string().min(1).max(500).optional(),
    at: z.iso.datetime({ offset: true }),
  }).superRefine((value, ctx) => {
    if (value.purpose === 'visit_reminder' && value.starts_at === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'starts_at is required for a visit_reminder',
        path: ['starts_at'],
      });
    }
    if (value.purpose === 'handoff_check' && (value.handed_off_at === undefined || value.handoff_reason === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'handed_off_at and handoff_reason are required for a handoff_check',
        path: ['handed_off_at'],
      });
    }
  }),
  output: z.object({ scheduled_at: z.iso.datetime({ offset: true }) }),
} as const;

/** Internal: the due check of one handoff. Emits temari.lead.handoff_unanswered.v1 only if nobody answered. */
export const leadHandoffCheck = {
  name: 'lead.handoff_check',
  description: 'Internal: due check of one handoff. Reports an unanswered handoff only while the lead stays in handoff and no person has replied, logged a call or booked a visit since handed_off_at.',
  input: z.object({
    lead_id: z.uuid(),
    handed_off_at: z.iso.datetime({ offset: true }),
    reason: z.string().min(1).max(500),
  }),
  output: z.object({ emitted: z.boolean() }),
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

/** Internal: adds one model call's tokens to the account's UTC day total. */
export const tokenUsageRecord = {
  name: 'token_usage.record',
  description: 'Internal: adds one model call\'s input and output tokens to the account\'s UTC day total.',
  input: z.object({
    input_tokens: z.int().min(0),
    output_tokens: z.int().min(0),
  }),
  output: z.object({ day: z.iso.date() }),
} as const;
