import type { AssistantContext } from '@temari/core';

/** Stored fragments are owned by callers of conversation.remember; the card shows the newest five. */
const MAX_NOTES = 5;

/** Newest stored session fragments, oldest first, capped for the lead card's `notas`. */
export function newestNotes(context: Pick<AssistantContext, 'memory'>): string[] {
  return context.memory.slice(-MAX_NOTES);
}
