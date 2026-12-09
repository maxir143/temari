import { z } from 'zod';

/**
 * Deterministic first-time setup steps for the user's agent. Each step is
 * derived from real account state (never agent-marked), so the answer is
 * the same no matter who asks. Panel and MCP both read this.
 */
const step = z.object({
  key: z.enum([
    'guide_started',
    'model_configured', // BYOK secret + chat model slot
    'availability_set',
    'webhook_created',
    'first_lead', // any lead ingested/imported
    'key_exchanged', // setup key rotated to a permanent key by a human
  ]),
  done: z.boolean(),
  // Panel or MCP URL the human must visit for human-only steps (key exchange).
  human_action: z.string().nullable(),
  hint: z.string(),
});

export const setupStatus = {
  name: 'setup.status',
  input: z.object({}),
  output: z.object({
    guide_started_at: z.iso.datetime().nullable(),
    steps: z.array(step),
    next_step: z.string().nullable(),
  }),
} as const;
