import { z } from 'zod';
import { AssistantDuePurpose } from '../commands/assistant.ts';

export const assistantDueV1 = {
  type: 'temari.assistant.due.v1',
  label: 'Asistente programado',
  group: 'Asistente',
  internal: true,
  data: z.object({
    lead_id: z.uuid(),
    purpose: AssistantDuePurpose,
    step: z.int().min(0),
    activity_id: z.uuid().optional(),
    silence_from: z.iso.datetime({ offset: true }).optional(),
    after_message_id: z.uuid().optional(),
    first_contact: z.boolean().optional(),
    starts_at: z.iso.datetime({ offset: true }).optional(),
    handed_off_at: z.iso.datetime({ offset: true }).optional(),
    handoff_reason: z.string().min(1).max(500).optional(),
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
} as const;
