import { z } from 'zod';

/**
 * In-session memory: durable facts as short text fragments, appended after a turn
 * and fed back to the assistant's context. Repeats are ignored, so a caller may
 * re-state the same fact every run.
 */
export const conversationRemember = {
  name: 'conversation.remember',
  description: 'Call to store durable facts from a conversation as short text fragments. Repeats are ignored, so restating the same fact in a later run stores nothing twice.',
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
  description: 'Call to get the internal conversation of a lead. It creates and pins one when absent; later calls return the same id.',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ conversation_id: z.uuid() }),
} as const;
