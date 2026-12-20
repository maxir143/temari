import { z } from 'zod';

/** Never exposes the subscription secret or its ciphertext. */
export const webhookList = {
  name: 'webhook.list',
  description: 'Call to review the account\'s webhook subscriptions before disabling one. The signing secret was shown once at creation and is never returned; deleted subscriptions are excluded.',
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
