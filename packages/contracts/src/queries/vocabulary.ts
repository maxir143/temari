import { z } from 'zod';
import { VocabularyLocale } from '../vocabulary/keys.ts';

export const vocabularySearch = {
  name: 'vocabulary.search',
  input: z.object({
    text: z.string().trim().min(1).max(120),
    domain: z.string().trim().max(60).optional(),
    locale: VocabularyLocale.optional(),
  }),
  output: z.object({
    locale: VocabularyLocale,
    matches: z.array(z.object({
      key: z.string(),
      label: z.string(),
    })).max(10),
  }),
} as const;

export const vocabularyGet = {
  name: 'vocabulary.get',
  input: z.object({
    locale: VocabularyLocale,
  }),
  output: z.object({
    locale: VocabularyLocale,
    entries: z.array(z.object({
      key: z.string(),
      label: z.string(),
      plural: z.string().nullable(),
      aliases: z.array(z.string()),
      overridden: z.boolean(),
    })),
  }),
} as const;
