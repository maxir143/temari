import { z } from 'zod';

export const importRecords = {
  name: 'import.records',
  description: 'Call to trace inbound records from a connection through the ETL phases. Raw payloads are never returned; page backwards with before_updated_at and before_id.',
  input: z.object({
    connection_id: z.uuid().optional(),
    status: z.enum(['received', 'mapped', 'transformed', 'loaded', 'blocked']).optional(),
    limit: z.number().int().min(1).max(200).default(100),
    // Keyset cursor: fetch rows strictly older than (before_updated_at, before_id).
    before_updated_at: z.iso.datetime().optional(),
    before_id: z.uuid().optional(),
  }),
  output: z.object({
    // No payload: raw vendor rows stay out of read surfaces.
    items: z.array(z.object({
      id: z.uuid(),
      connection_id: z.uuid(),
      source: z.string(),
      dedup_key: z.string(),
      status: z.string(),
      reason: z.string().nullable(),
      blocked_phase: z.string().nullable(),
      lead_id: z.uuid().nullable(),
      attempts: z.number().int(),
      created_at: z.iso.datetime(),
      updated_at: z.iso.datetime(),
    })),
  }),
} as const;
