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
    /** Drives the `send:<connection_id>` lane; null when the channel has no connection. */
    connection_id: z.uuid().nullable(),
    /**
     * The route captured at queue time: the address and thread the reply must use.
     * Optional because rows queued before the route existed carry neither key.
     */
    address: z.string().max(320).nullable().optional(),
    transport_ref: z.string().max(300).nullable().optional(),
  }),
  internal: true,
} as const;

/** Asks the host to deliver an internal reply: the owned channel has no sender. */
export const messageDeliveryRequestedV1 = {
  type: 'temari.message.delivery_requested.v1',
  label: 'Mensaje por entregar',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    channel: MessageChannel,
    body: z.string(),
    external_source: z.string().max(60).optional(),
    external_channel: z.enum(['whatsapp', 'sms', 'email']).optional(),
  }),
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
    // Legacy field: the host receives the body in delivery_requested, not in receipts.
    body: z.string().optional(),
    external_source: z.string().max(60).optional(),
    external_channel: z.enum(['whatsapp', 'sms', 'email']).optional(),
  }),
} as const;

export const messageWithheldV1 = {
  type: 'temari.message.withheld.v1',
  label: 'Mensaje retenido',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    reason: z.literal('window_closed'),
    reply_until: z.iso.datetime(),
    body: z.string(),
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
