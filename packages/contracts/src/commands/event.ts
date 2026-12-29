import { z } from 'zod';

export const eventRetry = {
  name: 'event.retry',
  description: 'Call to send a failed event again. A failed event goes back to queued with a fresh retry budget; any other state is left as it is and retried is false.',
  input: z.object({ event_id: z.uuid() }),
  output: z.object({ event_id: z.uuid(), retried: z.boolean() }),
} as const;
