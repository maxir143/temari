import { z } from 'zod';
import { QualificationField } from '../commands/assistant.ts';
import { ConversationTag } from '../commands/conversation.ts';
import { Email, LeadSource } from '../common.ts';
import { LeadStage } from '../queries/lead-list.ts';

export const leadIngestedV1 = {
  type: 'temari.lead.ingested.v1',
  label: 'Lead recibido',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    source: LeadSource,
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    first_contact: z.boolean().optional(),
    lead_waiting: z.boolean().optional(),
  }),
} as const;

export const leadReinquiredV1 = {
  type: 'temari.lead.reinquired.v1',
  label: 'Lead consultado de nuevo',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    inquiry_id: z.uuid(),
    source: LeadSource,
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    conflict_lead_ids: z.array(z.uuid()),
  }),
} as const;

export const leadContactSavedV1 = {
  type: 'temari.lead.contact_saved.v1',
  label: 'Contacto del lead guardado',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    name: z.string().nullable(),
    email: Email.nullable(),
  }),
} as const;

export const leadQuestionSavedV1 = {
  type: 'temari.lead.question_saved.v1',
  label: 'Pregunta del lead sin respuesta',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    question_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    property_id: z.uuid().nullable(),
    missing: z.string().min(1).max(500),
  }),
} as const;

export const leadQuestionAnsweredV1 = {
  type: 'temari.lead.question_answered.v1',
  label: 'Pregunta del lead respondida',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    question_id: z.uuid(),
    property_id: z.uuid().nullable(),
  }),
} as const;

export const leadOptOutRequestedV1 = {
  type: 'temari.lead.opt_out_requested.v1',
  label: 'Solicitud de baja',
  group: 'Bajas',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
  }),
} as const;

export const leadOptedOutV1 = {
  type: 'temari.lead.opted_out.v1',
  label: 'Lead dado de baja',
  group: 'Bajas',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    by: z.enum(['api_key', 'operator', 'assistant']),
  }),
} as const;

export const leadOptedInV1 = {
  type: 'temari.lead.opted_in.v1',
  label: 'Lead dado de alta de nuevo',
  group: 'Bajas',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    reason: z.string().min(1).max(500),
  }),
} as const;

export const leadOptOutResolvedV1 = {
  type: 'temari.lead.opt_out_resolved.v1',
  label: 'Solicitud de baja resuelta',
  group: 'Bajas',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
  }),
} as const;

export const leadQualifiedV1 = {
  type: 'temari.lead.qualified.v1',
  label: 'Lead calificado',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    fields: z.array(QualificationField),
  }),
} as const;

export const leadHandedOffV1 = {
  type: 'temari.lead.handed_off.v1',
  label: 'Lead derivado o alerta para una persona',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    reason: z.string().min(1).max(500),
    note: z.string().min(1).max(1000).nullable(),
    repeat: z.boolean(),
    tags: z.array(ConversationTag),
    open_questions: z.array(z.object({
      question_id: z.uuid(),
      message_id: z.uuid(),
      property_id: z.uuid().nullable(),
      missing: z.string(),
      asked_at: z.iso.datetime({ offset: true }),
    })),
  }),
} as const;

/** A handed-off lead nobody answered: emitted once per handoff, about an hour after it (or after the team's next opening). */
export const leadHandoffUnansweredV1 = {
  type: 'temari.lead.handoff_unanswered.v1',
  label: 'Derivado sin respuesta de una persona',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    reason: z.string().min(1).max(500),
    handed_off_at: z.iso.datetime({ offset: true }),
  }),
} as const;

export const AssistantResumedCause = z.enum(['resume', 'no_show']);
export type AssistantResumedCause = z.infer<typeof AssistantResumedCause>;

export const leadAssistantResumedV1 = {
  type: 'temari.lead.assistant_resumed.v1',
  label: 'Asistente reanudado',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    cause: AssistantResumedCause,
  }),
} as const;

export const leadStageChangedV1 = {
  type: 'temari.lead.stage_changed.v1',
  label: 'Etapa del lead cambiada',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    from: LeadStage,
    to: LeadStage,
    reason: z.string().min(1).max(500).optional(),
  }),
} as const;

export const leadMergedV1 = {
  type: 'temari.lead.merged.v1',
  label: 'Lead fusionado',
  group: 'Leads',
  data: z.object({
    lead_id: z.uuid(),
    merged_lead_id: z.uuid(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
  }),
} as const;
