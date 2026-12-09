import { z } from 'zod';
import { ConnectionSource } from '../common.ts';

export const connectionCreate = {
  name: 'connection.create',
  input: z.object({
    source: ConnectionSource,
    name: z.string().trim().min(1).max(80),
  }),
  output: z.object({ connection_id: z.uuid(), secret: z.string() }),
} as const;

/** Disable a source. Kept a command so the panel and API share one write path. */
export const connectionDisable = {
  name: 'connection.disable',
  input: z.object({
    connection_id: z.uuid(),
    // A worker only disables the credential that actually failed; relink races are benign.
    expected_credentials: z.string().optional(),
  }),
  output: z.object({ disabled: z.boolean() }),
} as const;
