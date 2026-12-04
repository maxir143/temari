import { z } from 'zod';
import { ConnectionSource } from '../common.ts';

/**
 * Settings view of source and channel connections. Never expose secret_hash,
 * credentials, cursor or lease fields here — only display-safe columns.
 */
export const connectionList = {
  name: 'connection.list',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      id: z.uuid(),
      kind: ConnectionSource,
      status: z.enum(['active', 'disabled']),
      label: z.string(),
      external_ref_display: z.string().nullable(),
      // Google Ads needs its webhook URL; the key is not shared by this query.
      webhook_path: z.string().optional(),
      created_at: z.iso.datetime(),
    })),
  }),
} as const;
