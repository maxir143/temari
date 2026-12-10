import {
  localeForCountry, normalizeVocabularyText, vocabularyEntry, vocabularyGet, vocabularyKeys,
  vocabularySearch, VOCABULARY_LOCALES,
  type VocabularyKey,
  type VocabularyLocale,
} from '@temari/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { accounts, accountVocabulary } from '../db/schema.ts';
import type { Tx } from '../pipeline.ts';
import type { QueryHandler } from './pipeline.ts';
import { loadVocabulary } from '../vocabulary/index.ts';

export const vocabularyGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = vocabularyGet.input.parse(input);
  return loadVocabulary(tx, ctx.accountId, parsed.locale);
};

const inDomain = (key: string, domain?: string) =>
  domain === undefined || key.split('.').slice(0, -1).join('.') === domain;

/**
 * Account-aware free-wording lookup. Base matching is `vocabularyLookup` (contracts);
 * the account's overrides join as extra words on top. Labels render in the requested
 * locale, defaulting to the account's locale.
 */
export async function searchVocabulary(
  tx: Tx, accountId: string, input: { text: string; domain?: string; locale?: VocabularyLocale },
): Promise<{ locale: VocabularyLocale; matches: Array<{ key: VocabularyKey; label: string }> }> {
  const [account] = await tx.select({ country: accounts.country }).from(accounts)
    .where(eq(accounts.id, accountId)).limit(1);
  const locale = input.locale ?? localeForCountry(account?.country ?? 'MX');
  const matchLocales = input.locale ? [input.locale] : [...VOCABULARY_LOCALES];

  const overrides = await tx.select().from(accountVocabulary)
    .where(eq(accountVocabulary.accountId, accountId));
  const overrideByKey = new Map(overrides.map((row) => [`${row.locale}\u0000${row.key}`, row]));

  // Match over merged entries: an override replaces the base entry whole, so the
  // replaced base words no longer match for that account in that locale.
  const word = normalizeVocabularyText(input.text);
  const matched = new Set<VocabularyKey>();
  for (const key of vocabularyKeys()) {
    if (!inDomain(key, input.domain)) continue;
    for (const matchLocale of matchLocales) {
      const entry = overrideByKey.get(`${matchLocale}\u0000${key}`)
        ?? vocabularyEntry(matchLocale, key);
      const words = [entry.label, entry.plural ?? '', ...(entry.aliases ?? [])]
        .filter((w) => w !== '');
      if (words.some((candidate) => normalizeVocabularyText(candidate) === word)) {
        matched.add(key);
        break;
      }
    }
  }

  const order = vocabularyKeys();
  const byOverride = new Map(
    overrides.filter((row) => row.locale === locale).map((row) => [row.key, row.label]),
  );
  return {
    locale,
    matches: [...matched]
      .filter((key) => inDomain(key, input.domain))
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .slice(0, 10)
      .map((key) => ({ key, label: byOverride.get(key) ?? vocabularyEntry(locale, key).label })),
  };
}

export const vocabularySearchHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = vocabularySearch.input.parse(input);
  return searchVocabulary(tx, ctx.accountId, parsed);
};
