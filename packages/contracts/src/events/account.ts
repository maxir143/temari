import { z } from 'zod';

export const accountCreatedV1 = {
  type: 'temari.account.created.v1',
  data: z.object({
    account_id: z.uuid(),
    name: z.string(),
    country: z.enum(['MX', 'ES']),
  }),
} as const;
