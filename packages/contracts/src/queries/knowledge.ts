import { z } from 'zod';

const KnowledgeNoteFields = z.object({
  note_id: z.uuid(),
  title: z.string(),
  body: z.string(),
});

export const knowledgeList = {
  name: 'knowledge.list',
  description: 'Call to page through the account\'s knowledge notes. Newest updated first; pass the returned cursor to fetch the next page.',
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
  description: 'Call to find notes the assistant may use to answer a lead. Ranks title and body words by Spanish full-text relevance and returns at most five notes.',
  input: z.object({
    text: z.string().trim().min(1).max(200),
    limit: z.number().int().min(1).max(5).default(5),
  }),
  output: z.object({
    notes: z.array(KnowledgeNoteFields).max(5),
  }),
} as const;
