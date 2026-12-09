import { z } from 'zod';

/**
 * Starts (or returns) the account's deterministic agent setup.
 * Served once: the first call persists `guide_started_at`, later calls are
 * no-ops that return the same state so the agent can safely retry.
 */
export const setupStart = {
  name: 'setup.start',
  input: z.object({}),
  output: z.object({
    started_at: z.iso.datetime(),
    already_started: z.boolean(),
  }),
} as const;
