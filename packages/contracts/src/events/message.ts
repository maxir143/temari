import { z } from 'zod';
import { MessageChannel } from '../message.ts';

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

/** The worker's dispatch trigger for an external-channel reply. Internal: never subscribable. */
export const messageOutboundRequestedV1 = {
  type: 'temari.message.outbound_requested.v1',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    channel: MessageChannel,
    /** Drives the `send:<connection_id>` lane; null when the session has no transport yet. */
    connection_id: z.uuid().nullable(),
  }),
  internal: true,
} as const;

export const messageSentV1 = {
  type: 'temari.message.sent.v1',
  label: 'Mensaje enviado',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    channel: MessageChannel,
    status: z.enum(['sent', 'delivered']),
  }),
} as const;

export const messageFailedV1 = {
  type: 'temari.message.failed.v1',
  label: 'Mensaje fallido',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    channel: MessageChannel,
    error: z.string().max(500).optional(),
  }),
} as const;
