import { z } from 'zod';

export const eventFailedList = {
  name: 'event.failed_list',
  description: 'Call to list events that ran out of retries, newest first. Shows type, subject, lane and last error, never the payload. Use event.retry to send one again.',
  input: z.object({
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    items: z.array(z.object({
      event_id: z.uuid(),
      type: z.string(),
      subject: z.string(),
      lane: z.string().nullable(),
      attempts: z.number().int().min(0),
      last_error: z.string().nullable(),
      created_at: z.iso.datetime(),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;
