import {
  normalizeVocabularyText, vocabularyEntry, vocabularyKeys,
  type VocabularyKey, type VocabularyLocale,
} from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accountVocabulary } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { canonicalHash } from '../serialization.ts';
import type { Tx } from '../pipeline.ts';

/** Keys group by the part before the last dot: `kind.house` lives in domain `kind`. */
function keyDomain(key: string): string {
  return key.split('.').slice(0, -1).join('.');
}

type SetInput = {
  locale: VocabularyLocale;
  key: string;
  label: string;
  plural?: string;
  aliases?: string[];
};

/** Upsert the account's one override row per (locale, key); an identical set is a no-op. */
export async function setVocabularyOverride(
  tx: Tx, accountId: string, input: SetInput,
): Promise<{ key: string; locale: VocabularyLocale; updated: boolean }> {
  const overrides = await tx.select().from(accountVocabulary).where(and(
    eq(accountVocabulary.accountId, accountId),
    eq(accountVocabulary.locale, input.locale),
  ));
  const existing = overrides.find((row) => row.key === input.key);

  const next = {
    label: input.label,
    plural: input.plural ?? null,
    aliases: input.aliases ?? [],
  };
  const identical = existing && existing.label === next.label
    && existing.plural === next.plural
    && canonicalHash(existing.aliases) === canonicalHash(next.aliases);
  if (identical) {
    return { key: input.key, locale: input.locale, updated: false };
  }

  // A label must map back to one key within its domain and locale (docs/domains/vocabulary.md),
  // so the effective dictionary may hold this word on the current key only.
  // shortcut: check-then-write, two concurrent sets can both pass; add a normalized-label
  // unique index when overrides start arriving concurrently.
  const word = normalizeVocabularyText(next.label);
  const byKey = new Map(overrides.map((row) => [row.key, row.label]));
  const clash = vocabularyKeys().find((key) => key !== input.key
    && keyDomain(key) === keyDomain(input.key)
    && normalizeVocabularyText(byKey.get(key) ?? vocabularyEntry(input.locale, key).label) === word);
  if (clash) throw new CommandError('invalid_input', 'label_conflict');

  if (existing) {
    await tx.update(accountVocabulary).set({ ...next, updatedAt: new Date() })
      .where(eq(accountVocabulary.id, existing.id));
  } else {
    await tx.insert(accountVocabulary).values({
      id: newId(), accountId, locale: input.locale, key: input.key, ...next,
    });
  }
  return { key: input.key, locale: input.locale, updated: true };
}

/** Delete the account's override for (locale, key); nothing stored = nothing removed. */
export async function resetVocabularyOverride(
  tx: Tx, accountId: string, input: { locale: VocabularyLocale; key: string },
): Promise<{ key: string; locale: VocabularyLocale; removed: boolean }> {
  const overrides = await tx.select().from(accountVocabulary).where(and(
    eq(accountVocabulary.accountId, accountId),
    eq(accountVocabulary.locale, input.locale),
  ));
  const existing = overrides.find((row) => row.key === input.key);
  if (existing) {
    // Reset restores the base label, which another key may have claimed since (docs/domains/vocabulary.md).
    // the command contract's refine guarantees key is a catalog key
    const word = normalizeVocabularyText(vocabularyEntry(input.locale, input.key as VocabularyKey).label);
    const byKey = new Map(overrides.map((row) => [row.key, row.label]));
    const clash = vocabularyKeys().find((key) => key !== input.key
      && keyDomain(key) === keyDomain(input.key)
      && normalizeVocabularyText(byKey.get(key) ?? vocabularyEntry(input.locale, key).label) === word);
    if (clash) throw new CommandError('invalid_input', 'label_conflict');
  }

  const removed = await tx.delete(accountVocabulary).where(and(
    eq(accountVocabulary.accountId, accountId),
    eq(accountVocabulary.locale, input.locale),
    eq(accountVocabulary.key, input.key),
  )).returning({ id: accountVocabulary.id });
  return { key: input.key, locale: input.locale, removed: removed.length > 0 };
}

/**
 * Every catalog key in the given locale: the base entry, replaced whole by the
 * account's override when one exists. Overrides never add or remove keys.
 */
export async function loadVocabulary(
  tx: Tx, accountId: string, locale: VocabularyLocale,
): Promise<{ locale: VocabularyLocale; entries: Array<{
  key: string; label: string; plural: string | null; aliases: string[]; overridden: boolean;
}> }> {
  const overrides = await tx.select().from(accountVocabulary).where(and(
    eq(accountVocabulary.accountId, accountId),
    eq(accountVocabulary.locale, locale),
  ));
  const byKey = new Map(overrides.map((row) => [row.key, row]));
  const entries = vocabularyKeys().map((key) => {
    const override = byKey.get(key);
    if (override) {
      return {
        key, label: override.label, plural: override.plural,
        aliases: override.aliases, overridden: true,
      };
    }
    const base = vocabularyEntry(locale, key);
    return {
      key, label: base.label, plural: base.plural ?? null,
      aliases: base.aliases ?? [], overridden: false,
    };
  });
  return { locale, entries };
}
