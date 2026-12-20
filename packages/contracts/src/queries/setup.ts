import { z } from 'zod';

/**
 * Deterministic first-time setup steps for the user's agent. Each step is
 * derived from real account state (never agent-marked), so the answer is
 * the same no matter who asks. Panel and MCP both read this.
 */
const step = z.object({
  key: z.enum([
    'model_configured', // BYOK secret + chat model slot
    'availability_set',
    'webhook_created',
    'first_lead', // any lead ingested/imported
  ]),
  done: z.boolean(),
  hint: z.string(),
});

export const setupStatus = {
  name: 'setup.status',
  description: 'Call to see which first-time steps remain for the account. Derived from real state (chat model slot, availability, webhook, first lead or uploaded CSV), never from agent marks.',
  input: z.object({}),
  output: z.object({
    steps: z.array(step),
    next_step: z.string().nullable(),
  }),
} as const;
