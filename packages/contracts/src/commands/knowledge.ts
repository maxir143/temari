import { z } from 'zod';

export const knowledgeUpsert = {
  name: 'knowledge.upsert',
  description: 'Call to add or edit an account knowledge note that the assistant searches for answers. Omit note_id to create one; accounts are capped at 500 notes.',
  input: z.object({
    note_id: z.uuid().optional(),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(4000),
  }),
  output: z.object({
    note_id: z.uuid(),
    created: z.boolean(),
  }),
} as const;

export const knowledgeDelete = {
  name: 'knowledge.delete',
  description: 'Call to remove a knowledge note from the account. Only notes owned by the account can be deleted, and a missing note is a not-found error.',
  input: z.object({ note_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;
