import { and, desc, eq, sql } from 'drizzle-orm';
import { foldSql } from '../db/fold.ts';
import type { Db } from '../db/client.ts';
import { accounts, properties } from '../db/schema.ts';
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
  nameWords: string[];
  neighborhoodWords: string[];
  cityWords: string[];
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

/**
 * Homes the lead's visible texts point to, newest text first: full name match beats
 * a neighborhood match, which beats a city match. No match returns the first active
 * homes in property.search order.
 */
export async function findMentionedHomes(
  db: Db,
  accountId: string,
  texts: string[],
  limit = 3,
): Promise<MentionedHomes> {
  return withAccount(db, accountId, async (tx) => {
    // shortcut: reads every active home of the account per reply, filter in SQL when an account passes ~10,000 homes.
    const rows = await tx.select({
      id: properties.id,
      name: properties.name,
      neighborhood: sql<string | null>`place.neighborhood`,
      city: sql<string | null>`place.city`,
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
      nameWords: placeWords(row.nameFold),
      neighborhoodWords: row.neighborhoodFold === null ? [] : placeWords(row.neighborhoodFold),
      cityWords: row.cityFold === null ? [] : placeWords(row.cityFold),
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

    return { found_by: 'none', homes: homes.slice(0, capped).map(toHome) };
  });
}
