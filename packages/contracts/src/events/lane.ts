import { z } from 'zod';

export const laneOpenedV1 = {
  type: 'temari.lane.opened.v1',
  label: 'Cola pausada',
  group: 'Sistema',
  data: z.object({
    lane: z.string(),
    opened_at: z.iso.datetime(),
    probe_at: z.iso.datetime(),
    // Deprecated: no longer emitted; raw error text never leaves the worker.
    last_error: z.string().optional(),
  }),
} as const;

export const laneClosedV1 = {
  type: 'temari.lane.closed.v1',
  label: 'Cola reanudada',
  group: 'Sistema',
  data: z.object({
    lane: z.string(),
    closed_by: z.enum(['probe', 'resume']),
  }),
} as const;
