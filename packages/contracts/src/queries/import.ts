import { z } from 'zod';

/**
 * Import activity of the source connections. Display-safe only: no cursor,
 * credentials or page URLs — the watermark is summarized as since/completed.
 */
export const importOverview = {
  name: 'import.overview',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      connection_id: z.uuid(),
      source: z.string(),
      status: z.enum(['active', 'disabled']),
      streams: z.array(z.object({
        stream: z.enum(['properties', 'statuses', 'contacts', 'contact_requests']),
        // Stored watermarks are text; an old non-ISO value must not fail the read.
        since: z.string().nullable(),
        completed: z.string().nullable(),
        // Start of an unfinished scan: `completed` is still its pending target.
        scanSince: z.string().nullable(),
        last_error: z.string().nullable(),
        last_error_at: z.string().nullable(),
      })),
      counts: z.object({
        // A source-wide measure: null on a second connection of the same source.
        properties: z.number().int().nullable(),
        leads: z.number().int(),
        blocked: z.number().int(),
      }),
    })),
  }),
} as const;

export const importRecords = {
  name: 'import.records',
  input: z.object({
    connection_id: z.uuid().optional(),
    status: z.enum(['received', 'mapped', 'transformed', 'loaded', 'blocked']).optional(),
    limit: z.number().int().min(1).max(200).default(100),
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
