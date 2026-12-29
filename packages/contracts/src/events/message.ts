import { z } from 'zod';
import { LeadMediaLinks, MediaLinks, MessageCategory, MessageChannel, MessageService } from '../message.ts';

export const messageReceivedV1 = {
  type: 'temari.message.received.v1',
  label: 'Mensaje recibido',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    attachments: LeadMediaLinks,
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
  }),
} as const;

/** Asks the host to deliver a reply on any channel: the host owns every transport. */
export const messageDeliveryRequestedV1 = {
  type: 'temari.message.delivery_requested.v1',
  label: 'Mensaje por entregar',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    channel: MessageChannel,
    service: MessageService.nullable(),
    body: z.string(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    /** The route captured for this channel and service pair; null when there is none. */
    address: z.string().max(320).nullable(),
    transport_ref: z.string().max(300).nullable(),
    /** Email subject when the message has one. */
    subject: z.string().max(300).optional(),
    attachments: MediaLinks,
    category: MessageCategory.nullable(),
    /** Set for a visit reminder or rebook; null otherwise. */
    activity_id: z.uuid().nullable(),
    /** The message this one answers; null when none or when it is not stored. */
    reply_to: z.object({
      message_id: z.uuid(),
      ref_source: z.string().nullable(),
      ref_id: z.string().nullable(),
    }).nullable(),
  }),
} as const;

/** A stored message's text changed; no text in the event, the worker reads the versions. */
export const messageEditedV1 = {
  type: 'temari.message.edited.v1',
  label: 'Mensaje editado',
  group: 'Mensajes',
  data: z.object({
    lead_id: z.uuid(),
    conversation_id: z.uuid(),
    message_id: z.uuid(),
    direction: z.enum(['inbound', 'outbound']),
    logged: z.boolean(),
    /** The version the edit created; the message's current version when the event was written. */
    version: z.int().min(2),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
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
    service: MessageService.nullable(),
    status: z.enum(['sent', 'delivered']),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    category: MessageCategory.nullable(),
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
    attachments: MediaLinks,
    channel: MessageChannel,
    service: MessageService.nullable(),
    category: MessageCategory.nullable(),
    /** Set for a visit reminder or rebook; null otherwise. */
    activity_id: z.uuid().nullable(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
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
    service: MessageService.nullable(),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
    category: MessageCategory.nullable(),
    error: z.string().max(500).optional(),
  }),
} as const;
