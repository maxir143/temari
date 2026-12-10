import type { VocabularyEntry, VocabularyKey, VocabularyLocale } from './keys.ts';
import { vocabularyKeys } from './keys.ts';
import { EN_VOCABULARY } from './en.ts';
import { EN_GB_VOCABULARY } from './en-GB.ts';
import { ES_MX_VOCABULARY } from './es-MX.ts';
import { ES_ES_VOCABULARY } from './es-ES.ts';

export * from './keys.ts';
export { EN_VOCABULARY, EN_GB_VOCABULARY, ES_MX_VOCABULARY, ES_ES_VOCABULARY };

const BASES: Record<VocabularyLocale, Record<VocabularyKey, VocabularyEntry>> = {
  en: EN_VOCABULARY,
  'en-GB': EN_VOCABULARY,
  'es-MX': ES_MX_VOCABULARY,
  'es-ES': ES_MX_VOCABULARY,
};

const DELTAS: Partial<Record<VocabularyLocale, Partial<Record<VocabularyKey, VocabularyEntry>>>> = {
  'en-GB': EN_GB_VOCABULARY,
  'es-ES': ES_ES_VOCABULARY,
};

/** Entry for a key in a locale: its delta entry when present, else the base entry. Throws on an unknown key. */
export function vocabularyEntry(locale: VocabularyLocale, key: VocabularyKey): VocabularyEntry {
  if (!(vocabularyKeys() as readonly string[]).includes(key)) {
    throw new Error(`unknown vocabulary key: ${key}`);
  }
  return DELTAS[locale]?.[key] ?? BASES[locale][key];
}
