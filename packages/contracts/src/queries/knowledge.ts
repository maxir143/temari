import { z } from 'zod';
import { KnowledgeTopic } from '../commands/knowledge.ts';

const KnowledgeNoteFields = z.object({
  note_id: z.uuid(),
  title: z.string(),
  body: z.string(),
  topic: KnowledgeTopic,
});

export const knowledgeList = {
  name: 'knowledge.list',
  description: 'Call to page through the account\'s knowledge notes. Newest updated first; pass the returned cursor to fetch the next page; optional topic filters to one topic.',
  input: z.object({
    cursor: z.string().max(1000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
    topic: KnowledgeTopic.optional(),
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
  description: 'Call to find notes the assistant may use to answer a lead. Ranks title and body words by Spanish full-text relevance and returns at most five notes; optional topic limits results to one topic.',
  input: z.object({
    text: z.string().trim().min(1).max(200),
    limit: z.number().int().min(1).max(5).default(5),
    topic: KnowledgeTopic.optional(),
  }),
  output: z.object({
    notes: z.array(KnowledgeNoteFields).max(5),
  }),
} as const;
