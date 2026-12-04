import { z } from 'zod';
import { MessageChannel, MessageStatus } from '../commands/message.ts';

export const messageOutboundRequestedV1 = {
  type: 'temari.message.outbound_requested.v1',
  data: z.object({
    message_id: z.uuid(),
    conversation_id: z.uuid(),
    channel: MessageChannel,
    connection_id: z.uuid(),
  }),
  internal: true,
} as const;

export const messageReceivedV1 = {
  type: 'temari.message.received.v1',
  data: z.object({
    message_id: z.uuid(),
    conversation_id: z.uuid(),
    lead_id: z.uuid(),
  }),
} as const;

export const messageStatusChangedV1 = {
  type: 'temari.message.status_changed.v1',
  data: z.object({
    message_id: z.uuid(),
    from: MessageStatus,
    to: MessageStatus,
  }),
} as const;
