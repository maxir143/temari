import { z } from 'zod';
import { ConnectionSource } from '../common.ts';

export const connectionCreate = {
  name: 'connection.create',
  description: 'Call to link a CSV or API source. Returns only the connection id; no secret is issued.',
  input: z.object({
    source: ConnectionSource,
    name: z.string().trim().min(1).max(80),
  }),
  output: z.object({ connection_id: z.uuid() }),
} as const;

/** Disable a source. Kept a command so the panel and API share one write path. */
export const connectionDisable = {
  name: 'connection.disable',
  description: 'Call to set one connection to disabled. Only the stored status changes: no import reads it yet, so CSV import still works. An already disabled connection returns false.',
  input: z.object({
    connection_id: z.uuid(),
  }),
  output: z.object({ disabled: z.boolean() }),
} as const;
