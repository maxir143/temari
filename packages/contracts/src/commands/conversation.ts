import { z } from 'zod';

/**
 * In-session memory: durable facts as short text fragments, appended after a turn
 * and fed back to the assistant's context. Repeats are ignored, so a caller may
 * re-state the same fact every run.
 */
export const conversationRemember = {
  name: 'conversation.remember',
  input: z.object({
    lead_id: z.uuid(),
    fragments: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  }),
  output: z.object({ stored: z.int().min(0) }),
} as const;

/**
 * Internal: creates and pins the lead session if absent. Idempotent: an existing
 * session returns its id unchanged.
 */
export const conversationEnsure = {
  name: 'conversation.ensure',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ conversation_id: z.uuid() }),
} as const;
