import { z } from 'zod';

export const knowledgeUpsert = {
  name: 'knowledge.upsert',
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
  input: z.object({ note_id: z.uuid() }),
  output: z.object({ deleted: z.literal(true) }),
} as const;
