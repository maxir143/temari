import { z } from 'zod';

/** Never exposes the subscription secret or its ciphertext. */
export const webhookList = {
  name: 'webhook.list',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      id: z.uuid(),
      url: z.string(),
      event_types: z.array(z.string()),
      status: z.enum(['active', 'disabled']),
      created_at: z.iso.datetime(),
    })),
  }),
} as const;
