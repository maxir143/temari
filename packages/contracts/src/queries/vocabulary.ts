import { z } from 'zod';
import { VocabularyLocale } from '../vocabulary/keys.ts';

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
