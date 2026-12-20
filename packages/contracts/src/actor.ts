import { z } from 'zod';

export const Actor = z.object({
  type: z.enum(['assistant', 'api_key', 'operator', 'system', 'integration']),
  id: z.string().min(1),
});

export type Actor = z.infer<typeof Actor>;
