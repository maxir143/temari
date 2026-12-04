import { z } from 'zod';

export const appointmentBookedV1 = {
  type: 'temari.appointment.booked.v1',
  data: z.object({
    activity_id: z.uuid(),
    lead_id: z.uuid(),
    user_id: z.uuid(),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
  }),
} as const;

export const appointmentCancelledV1 = {
  type: 'temari.appointment.cancelled.v1',
  data: z.object({ activity_id: z.uuid(), lead_id: z.uuid() }),
} as const;
