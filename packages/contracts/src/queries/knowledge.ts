import { z } from 'zod';

const KnowledgeNoteFields = z.object({
  note_id: z.uuid(),
  title: z.string(),
  body: z.string(),
});

export const knowledgeList = {
  name: 'knowledge.list',
  input: z.object({
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.object({
    notes: z.array(KnowledgeNoteFields.extend({
      updated_at: z.iso.datetime(),
    })),
    next_cursor: z.string().nullable(),
  }),
} as const;

export const knowledgeSearch = {
  name: 'knowledge.search',
  input: z.object({
    text: z.string().trim().min(1).max(200),
    limit: z.number().int().min(1).max(5).default(5),
  }),
  output: z.object({
    notes: z.array(KnowledgeNoteFields).max(5),
  }),
} as const;
