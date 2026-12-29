import { and, desc, eq, sql } from 'drizzle-orm';
import { foldSql } from '../db/fold.ts';
import type { Db } from '../db/client.ts';
import { accounts, properties, propertyOperations } from '../db/schema.ts';
import { withAccount, type Tx } from '../db/scope.ts';
import { placeWords } from '../inventory/place-words.ts';
import { effectivePlaceLateralSql } from '../inventory/property.ts';
import { inventoryScopeSql, type InventoryScope } from '../inventory/scope.ts';
import { topUse } from './main-use.ts';

/** Words of a folded name or text; an ordinal mark (º, ª, with an optional dot) is one space before placeWords sees it. */
const wordsOf = (folded: string) => placeWords(folded.replace(/\s*\.?\s*[ºª]\s*/g, ' '));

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

/** Strong names: enough letters, or 4 letters or digits (a unit number). Prices with thousands groups never reach 4. */
function isStrongName(words: readonly string[]): boolean {
  return usableWords(words) || words.join('').replace(/[^\p{L}\p{Nd}]/gu, '').length >= 4;
}

function sameWords(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((word, index) => word === right[index]);
}

/** A name counts by the name rule: a strong name anywhere in the text, a weak one only when the text is just that name. */
function countsByName(home: HomeRow, textWords: readonly string[]): boolean {
  if (home.nameWords.length === 0 || !containsWordSequence(textWords, home.nameWords)) return false;
  return isStrongName(home.nameWords) || sameWords(textWords, home.nameWords);
}

/** Start offsets where needle occurs as whole words in haystack. */
function occurrences(haystack: readonly string[], needle: readonly string[]): number[] {
  const starts: number[] = [];
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    if (needle.every((word, offset) => haystack[start + offset] === word)) starts.push(start);
  }
  return starts;
}

/** Whole folded word sequence, never a substring inside a longer word. */
function containsWordSequence(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    if (needle.every((word, offset) => haystack[start + offset] === word)) return true;
  }
  return false;
}

/** Folded determiners that make a following one-word place a common noun ("una lista"). */
const DETERMINERS = new Set([
  'un', 'una', 'unos', 'unas', 'algun', 'alguna', 'otro', 'otra', 'mi', 'tu', 'su',
  'a', 'an', 'my', 'your', 'another', 'some',
]);

/** Folded words of a text; excused when a determiner sits right before, with only spaces between. */
function rawWords(folded: string): { word: string; excused: boolean }[] {
  const words: { word: string; excused: boolean }[] = [];
  let end = 0;
  for (const match of folded.matchAll(/[\p{L}\p{N}]+/gu)) {
    const start = match.index!;
    const previous = words[words.length - 1];
    const gap = folded.slice(end, start);
    words.push({
      word: match[0],
      excused: previous !== undefined && DETERMINERS.has(previous.word) && /^ +$/.test(gap),
    });
    end = start + match[0].length;
  }
  return words;
}

/** A place counts in a text, unless its one word only ever follows a determiner there. */
function namesPlace(folded: string, textWords: readonly string[], place: readonly string[]): boolean {
  if (!containsWordSequence(textWords, place)) return false;
  if (place.length > 1) return true;
  const words = rawWords(folded);
  const starts = occurrences(words.map((word) => word.word), place);
  return starts.length === 0 || starts.some((start) => !words[start]!.excused);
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

/** Main use first, then no use, then other uses; with no main use, residential stands in for it. */
function useRank(use: string | null, mainUse: string | null): number {
  if (use === (mainUse ?? 'residential')) return 0;
  return use === null ? 1 : 2;
}

/**
 * Fallback for a lead who named no home: per use rank (main use, no use, other), homes in
 * the account currency first, one home per city first, then the rest, never a repeat of a
 * name and place already taken. Returns the picks sorted by group, search order inside a group.
 */
function spreadHomes(homes: HomeRow[], limit: number): HomeRow[] {
  const counts = new Map<string, number>();
  for (const home of homes) {
    if (home.use !== null) counts.set(home.use, (counts.get(home.use) ?? 0) + 1);
  }
  const mainUse = topUse([...counts].map(([use, count]) => ({ use, homes: count })));
  const picks: HomeRow[] = [];
  const keys = new Set<string>();
  const take = (home: HomeRow) => {
    picks.push(home);
    keys.add(home.key);
  };
  for (const rank of [0, 1, 2]) {
    for (const inCurrency of [true, false]) {
      const group = homes.filter((home) =>
        useRank(home.use, mainUse) === rank && home.inCurrency === inCurrency);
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
  const group = (home: HomeRow) => useRank(home.use, mainUse) * 2 + (home.inCurrency ? 0 : 1);
  return picks.sort((a, b) =>
    group(a) - group(b) || homes.indexOf(a) - homes.indexOf(b));
}

/** Every active home of the account, search order. */
async function readHomes(
  tx: Tx, accountId: string, currency?: string, scope?: InventoryScope,
): Promise<HomeRow[]> {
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
    .where(and(
      eq(properties.accountId, accountId), eq(properties.active, true), inventoryScopeSql(scope),
    ))
    .orderBy(desc(properties.updatedAt), desc(properties.id));

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    place: publicPlace(row.neighborhood, row.city),
    use: row.use,
    inCurrency: row.inCurrency,
    nameWords: wordsOf(row.nameFold),
    neighborhoodWords: row.neighborhoodFold === null ? [] : wordsOf(row.neighborhoodFold),
    cityWords: row.cityFold === null ? [] : wordsOf(row.cityFold),
    city: row.cityFold ?? '',
    key: [row.nameFold, row.neighborhoodFold ?? '', row.cityFold ?? ''].join('|'),
  }));
}

const toMentionedHome = (home: HomeRow): MentionedHome => ({
  id: home.id, name: home.name, place: home.place,
});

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
  scope?: InventoryScope,
): Promise<MentionedHomes> {
  return withAccount(db, accountId, async (tx) => {
    const homes = await readHomes(tx, accountId, currency, scope);
    const capped = Math.max(0, limit);

    const textFolds = await foldTexts(tx, accountId, texts);
    for (const textFold of textFolds) {
      const textWords = wordsOf(textFold);
      if (textWords.length === 0) continue;

      const byName = homes.filter((home) => countsByName(home, textWords));
      if (byName.length > 0) {
        return { found_by: 'name', homes: byName.slice(0, capped).map(toMentionedHome) };
      }
      const byNeighborhood = homes.filter((home) =>
        usableWords(home.neighborhoodWords)
        && namesPlace(textFold, textWords, home.neighborhoodWords));
      if (byNeighborhood.length > 0) {
        return { found_by: 'place', homes: byNeighborhood.slice(0, capped).map(toMentionedHome) };
      }
      const byCity = homes.filter((home) =>
        usableWords(home.cityWords) && namesPlace(textFold, textWords, home.cityWords));
      if (byCity.length > 0) {
        return { found_by: 'place', homes: byCity.slice(0, capped).map(toMentionedHome) };
      }
    }

    return { found_by: 'none', homes: spreadHomes(homes, capped).map(toMentionedHome) };
  });
}

/**
 * The homes to refuse a booking of targetId for: the homes the newest text that names a home names by the
 * name rule (a strong name anywhere, a weak one only when the text is just that name), unless that text names
 * the target by the rule (then []). A weak name of the target in a longer text allows it only when no home is
 * named by the rule in that text; otherwise that text refuses those homes. A shorter matched name is dropped
 * only where its words sit solely inside a longer matched name. Texts naming no home are skipped. One home read.
 */
export async function findNamedHomes(
  db: Db,
  accountId: string,
  texts: string[],
  targetId: string,
  scope?: InventoryScope,
): Promise<MentionedHome[]> {
  return withAccount(db, accountId, async (tx) => {
    const homes = await readHomes(tx, accountId, undefined, scope);
    const textFolds = await foldTexts(tx, accountId, texts);
    for (const textFold of textFolds) {
      const textWords = wordsOf(textFold);
      if (textWords.length === 0) continue;
      const matched = homes.filter((home) =>
        home.nameWords.length > 0 && containsWordSequence(textWords, home.nameWords));
      const named = matched.filter((home) => {
        const longer = matched.filter((other) =>
          other.nameWords.length > home.nameWords.length
          && containsWordSequence(other.nameWords, home.nameWords));
        if (longer.length === 0) return true;
        const spans = longer.flatMap((other) =>
          occurrences(textWords, other.nameWords).map((start) => ({ from: start, to: start + other.nameWords.length })));
        return occurrences(textWords, home.nameWords).some((start) =>
          !spans.some((span) => span.from <= start && start + home.nameWords.length <= span.to));
      });
      const byRule = named.filter((home) =>
        isStrongName(home.nameWords) || sameWords(textWords, home.nameWords));
      if (byRule.some((home) => home.id === targetId)) return [];
      if (byRule.length > 0) return byRule.map(toMentionedHome);
      if (named.some((home) => home.id === targetId)) return [];
    }
    return [];
  });
}
