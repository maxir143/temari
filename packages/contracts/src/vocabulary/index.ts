import type { VocabularyEntry, VocabularyKey, VocabularyLocale } from './keys.ts';
import { vocabularyKeys } from './keys.ts';
import { VOCABULARY_LOCALES } from './keys.ts';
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

export function normalizeVocabularyText(text: string): string {
  return text.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

/** Every label, plural and alias a key resolves to across the given locales. */
function resolvedWords(locale: VocabularyLocale, entry: VocabularyEntry): string[] {
  const words = [entry.label, entry.plural ?? '', ...(entry.aliases ?? [])];
  return words.filter((word) => word !== '');
}

/**
 * Free wording → vocabulary keys. Exact match only, against labels, plurals and aliases
 * in every locale. Without `domain`, every key takes part; ordering follows vocabularyKeys().
 */
export function vocabularyLookup(
  text: string,
  options?: { domain?: string; locales?: VocabularyLocale[] },
): VocabularyKey[] {
  const word = normalizeVocabularyText(text);
  if (word === '') return [];
  const locales = options?.locales ?? [...VOCABULARY_LOCALES];
  const matches: VocabularyKey[] = [];
  for (const key of vocabularyKeys()) {
    if (options?.domain !== undefined && key.split('.').slice(0, -1).join('.') !== options.domain) continue;
    if (locales.some((locale) => resolvedWords(locale, vocabularyEntry(locale, key)).some(
      (candidate) => normalizeVocabularyText(candidate) === word,
    ))) {
      matches.push(key);
    }
  }
  return matches;
}
