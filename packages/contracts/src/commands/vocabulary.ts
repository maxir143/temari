import { z } from 'zod';
import { VocabularyLocale } from '../vocabulary/keys.ts';
import { vocabularyKeys } from '../vocabulary/keys.ts';

const trimmedLabel = z.string().trim().min(1).max(120);

const vocabularyKeyRefine = z.string().refine(
  (key) => (vocabularyKeys() as readonly string[]).includes(key),
  { message: 'unknown vocabulary key' },
);

export const vocabularySet = {
  name: 'vocabulary.set',
  description: "Call to customize a catalog label, plural or aliases in one locale for the account. Adds or replaces the account's override for that locale and key; labels must stay unique within their domain.",
  input: z.object({
    locale: VocabularyLocale,
    key: vocabularyKeyRefine,
    label: trimmedLabel,
    plural: trimmedLabel.optional(),
    aliases: z.array(trimmedLabel).max(20).refine(
      (aliases) => new Set(aliases).size === aliases.length,
      { message: 'aliases must not repeat' },
    ).optional(),
  }),
  output: z.object({
    key: z.string(),
    locale: VocabularyLocale,
    updated: z.boolean(),
  }),
} as const;

export const vocabularyReset = {
  name: 'vocabulary.reset',
  description: "Call to drop the account's custom label for a catalog key and restore the base one. Nothing changes if no override exists; reset is rejected when another key in the same domain now carries the base label.",
  input: z.object({
    locale: VocabularyLocale,
    key: vocabularyKeyRefine,
  }),
  output: z.object({
    key: z.string(),
    locale: VocabularyLocale,
    removed: z.boolean(),
  }),
} as const;
