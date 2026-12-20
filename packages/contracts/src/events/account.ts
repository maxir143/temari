import { z } from 'zod';

export const accountCreatedV1 = {
  type: 'temari.account.created.v1',
  label: 'Cuenta creada',
  group: 'Sistema',
  data: z.object({
    account_id: z.uuid(),
    name: z.string(),
    country: z.enum(['MX', 'ES']),
    ref_source: z.string().nullable(),
    ref_id: z.string().nullable(),
  }),
} as const;
