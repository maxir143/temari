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
  }),
} as const;
