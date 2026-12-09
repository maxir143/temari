import { z } from 'zod';

export const messageReceivedV1 = {
  type: 'temari.message.received.v1',
  label: 'Mensaje recibido',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
  }),
} as const;
