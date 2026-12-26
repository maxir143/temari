import { and, desc, eq, sql } from 'drizzle-orm';
import { foldSql } from '../db/fold.ts';
import type { Db } from '../db/client.ts';
import { accounts, properties, propertyOperations } from '../db/schema.ts';
import { withAccount, type Tx } from '../db/scope.ts';
import { placeWords } from '../inventory/place-words.ts';
import { effectivePlaceLateralSql } from '../inventory/property.ts';

export type MentionedHome = {
  id: string;
  name: string;
  /** Public "colonia, ciudad" text; null when neither is known. Never a private address. */
  place: string | null;
};

export type MentionedHomes = {
  found_by: 'name' | 'place' | 'none';
  homes: MentionedHome[];
};

type HomeRow = {
  id: string;
  name: string;
  place: string | null;
  use: string | null;
  /** True when the home has an operation in the account currency. */
  inCurrency: boolean;
  nameWords: string[];
  neighborhoodWords: string[];
  cityWords: string[];
  /** Folded city; homes without a city share one bucket. */
  city: string;
  /** Folded name and place; equal keys are the same home for the fallback. */
  key: string;
};

const MIN_LETTERS = 3;

function lettersCount(words: readonly string[]): number {
  return words.join('').replace(/[^\p{L}]/gu, '').length;
}

function usableWords(words: readonly string[]): boolean {
  return words.length > 0 && lettersCount(words) >= MIN_LETTERS;
}

/** Whole folded word sequence, never a substring inside a longer word. */
function containsWordSequence(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    if (needle.every((word, offset) => haystack[start + offset] === word)) return true;
  }
  return false;
}

async function foldTexts(
  tx: Tx,
  accountId: string,
  texts: readonly string[],
): Promise<string[]> {
  if (texts.length === 0) return [];
  const [row] = await tx.select({
    folds: sql<string[]>`coalesce(array(
      select ${foldSql(sql`item.value`)}
      from jsonb_array_elements_text(${JSON.stringify(texts)}::jsonb)
        with ordinality as item(value, ord)
      order by item.ord
    ), '{}')`,
  }).from(accounts).where(eq(accounts.id, accountId)).limit(1);
  return row?.folds ?? [];
}

export function publicPlace(neighborhood: string | null, city: string | null): string | null {
  const parts = [neighborhood, city]
    .map((part) => part?.trim() ?? '')
    .filter((part) => part !== '');
  return parts.length > 0 ? parts.join(', ') : null;
}

function useRank(use: string | null): number {
  if (use === 'residential') return 0;
  return use === null ? 1 : 2;
}

/**
 * Fallback for a lead who named no home: per use rank (residential, no use, other), homes in
 * the account currency first, one home per city first, then the rest, never a repeat of a
 * name and place already taken. Returns the picks sorted by group, search order inside a group.
 */
function spreadHomes(homes: HomeRow[], limit: number): HomeRow[] {
  const picks: HomeRow[] = [];
  const keys = new Set<string>();
  const take = (home: HomeRow) => {
    picks.push(home);
    keys.add(home.key);
  };
  for (const rank of [0, 1, 2]) {
    for (const inCurrency of [true, false]) {
      const group = homes.filter((home) =>
        useRank(home.use) === rank && home.inCurrency === inCurrency);
      const cities = new Set<string>();
      const rest: HomeRow[] = [];
      for (const home of group) {
        if (picks.length >= limit) break;
        if (!cities.has(home.city) && !keys.has(home.key)) {
          cities.add(home.city);
          take(home);
        } else {
          rest.push(home);
        }
      }
      for (const home of rest) {
        if (picks.length >= limit) break;
        if (!keys.has(home.key)) take(home);
      }
    }
  }
  // Group order first (use rank, then account currency), search order inside a group.
  const group = (home: HomeRow) => useRank(home.use) * 2 + (home.inCurrency ? 0 : 1);
  return picks.sort((a, b) =>
    group(a) - group(b) || homes.indexOf(a) - homes.indexOf(b));
}

/**
 * Homes the lead's visible texts point to, newest text first: full name match beats
 * a neighborhood match, which beats a city match. No match returns a spread of active
 * homes (see spreadHomes), not just the last updated ones.
 */
export async function findMentionedHomes(
  db: Db,
  accountId: string,
  texts: string[],
  limit = 3,
  currency?: string,
): Promise<MentionedHomes> {
  return withAccount(db, accountId, async (tx) => {
    // shortcut: reads every active home of the account per reply, filter in SQL when an account passes ~10,000 homes.
    const rows = await tx.select({
      id: properties.id,
      name: properties.name,
      neighborhood: sql<string | null>`place.neighborhood`,
      city: sql<string | null>`place.city`,
      use: properties.use,
      inCurrency: currency === undefined
        ? sql<boolean>`false`
        : sql<boolean>`exists (select 1 from ${propertyOperations}
            where ${propertyOperations.propertyId} = ${properties.id}
              and ${propertyOperations.accountId} = ${accountId}
              and ${propertyOperations.currency} = ${currency})`,
      nameFold: sql<string>`${foldSql(properties.name)}`,
      neighborhoodFold: sql<string | null>`${foldSql(sql`place.neighborhood`)}`,
      cityFold: sql<string | null>`${foldSql(sql`place.city`)}`,
    }).from(properties)
      .leftJoinLateral(sql`${effectivePlaceLateralSql()} as place`, sql`true`)
      .where(and(eq(properties.accountId, accountId), eq(properties.active, true)))
      .orderBy(desc(properties.updatedAt), desc(properties.id));

    const homes: HomeRow[] = rows.map((row) => ({
      id: row.id,
      name: row.name,
      place: publicPlace(row.neighborhood, row.city),
      use: row.use,
      inCurrency: row.inCurrency,
      nameWords: placeWords(row.nameFold),
      neighborhoodWords: row.neighborhoodFold === null ? [] : placeWords(row.neighborhoodFold),
      cityWords: row.cityFold === null ? [] : placeWords(row.cityFold),
      city: row.cityFold ?? '',
      key: [row.nameFold, row.neighborhoodFold ?? '', row.cityFold ?? ''].join('|'),
    }));
    const capped = Math.max(0, limit);
    const toHome = (home: HomeRow): MentionedHome => ({
      id: home.id, name: home.name, place: home.place,
    });

    const textFolds = await foldTexts(tx, accountId, texts);
    for (const textFold of textFolds) {
      const textWords = placeWords(textFold);
      if (textWords.length === 0) continue;

      const byName = homes.filter((home) =>
        usableWords(home.nameWords) && containsWordSequence(textWords, home.nameWords));
      if (byName.length > 0) {
        return { found_by: 'name', homes: byName.slice(0, capped).map(toHome) };
      }
      const byNeighborhood = homes.filter((home) =>
        usableWords(home.neighborhoodWords)
        && containsWordSequence(textWords, home.neighborhoodWords));
      if (byNeighborhood.length > 0) {
        return { found_by: 'place', homes: byNeighborhood.slice(0, capped).map(toHome) };
      }
      const byCity = homes.filter((home) =>
        usableWords(home.cityWords) && containsWordSequence(textWords, home.cityWords));
      if (byCity.length > 0) {
        return { found_by: 'place', homes: byCity.slice(0, capped).map(toHome) };
      }
    }

    return { found_by: 'none', homes: spreadHomes(homes, capped).map(toHome) };
  });
}
