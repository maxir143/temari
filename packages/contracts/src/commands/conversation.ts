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
  description: 'Call to get a lead\'s conversation. It creates and pins one when absent; later calls return the same id.',
  input: z.object({ lead_id: z.uuid() }),
  output: z.object({ conversation_id: z.uuid() }),
} as const;

/** Marks a conversation for a human: a service complaint, a legal matter, a broker or a seller. */
export const ConversationTag = z.enum(['complaint', 'legal', 'broker', 'seller']);
export type ConversationTag = z.infer<typeof ConversationTag>;

export const conversationTag = {
  name: 'conversation.tag',
  description: 'Call to mark a lead\'s conversation as a complaint, a legal matter, a broker or a seller so a human can spot it; tagging twice keeps one tag.',
  input: z.object({
    lead_id: z.uuid(),
    tag: ConversationTag,
  }),
  output: z.object({ tags: z.array(ConversationTag) }),
} as const;

export const conversationUntag = {
  name: 'conversation.untag',
  description: 'Call when a human has resolved a complaint, a legal matter, a broker or a seller, to clear its tag from the conversation.',
  input: z.object({
    lead_id: z.uuid(),
    tag: ConversationTag,
  }),
  output: z.object({ tags: z.array(ConversationTag) }),
} as const;

/** Turn the listening flag on or off for a lead already in handoff. */
export const conversationListenSet = {
  name: 'conversation.listen_set',
  description: 'Call to switch the listening flag of a lead already in handoff. While listening, the assistant reads each lead message and can move or cancel a visit and alert the human; it never chats with the lead.',
  input: z.object({
    lead_id: z.uuid(),
    listening: z.boolean(),
  }),
  output: z.object({ listening: z.boolean() }),
} as const;
