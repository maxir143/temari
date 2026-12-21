import { z } from 'zod';
import { ConnectionSource, LeadSource } from '../common.ts';

export const inboundReceivedV1 = {
  type: 'temari.inbound.received.v1',
  data: z.object({
    inbound_record_id: z.uuid(),
    connection_id: z.uuid(),
    source: ConnectionSource,
  }),
  internal: true,
} as const;

export const inboundTransformedV1 = {
  type: 'temari.inbound.transformed.v1',
  data: z.object({
    inbound_record_id: z.uuid(),
    connection_id: z.uuid(),
    source: LeadSource,
  }),
  internal: true,
} as const;

export const inboundBlockedV1 = {
  type: 'temari.inbound.blocked.v1',
  label: 'Registro entrante bloqueado',
  group: 'Sistema',
  data: z.object({
    inbound_record_id: z.uuid(),
    connection_id: z.uuid(),
    source: LeadSource,
    reason: z.string(),
    phase: z.enum(['transform', 'load']).optional(),
  }),
} as const;
