import { z } from 'zod';
import { ConnectionSource } from '../common.ts';

/**
 * Settings view of source connections. Never expose credentials here: only
 * display-safe columns.
 */
export const connectionList = {
  name: 'connection.list',
  description: 'Call to see which sources are linked and active before routing an import or a send. Credentials are never returned.',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      id: z.uuid(),
      kind: ConnectionSource,
      status: z.enum(['active', 'disabled']),
      label: z.string(),
      external_ref_display: z.string().nullable(),
      created_at: z.iso.datetime(),
    })),
  }),
} as const;
