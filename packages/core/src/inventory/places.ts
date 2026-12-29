import type { LocationMatch } from '@temari/contracts';
import { eq, sql, type SQL } from 'drizzle-orm';
import { foldSql } from '../db/fold.ts';
import { accounts, zones } from '../db/schema.ts';
import type { Tx } from '../pipeline.ts';
import {
  containsAllWords, hasDigitWord, isCdmxWords, isDigitWord, placeWords, sameSectionNumbers,
  sameWords, startsWithWords, stripWordPrefix, stripWordSuffix,
} from './place-words.ts';
import { effectivePlaceLateralSql } from './property.ts';
import { inventoryScopeSql, type InventoryScope } from './scope.ts';

export const PLACE_KEYS = ['state', 'city', 'neighborhood'] as const;
type PlaceKey = (typeof PLACE_KEYS)[number];
const PLACE_LEVELS: readonly PlaceKey[] = ['neighborhood', 'city', 'state'];

type ZoneMemberFolds = Partial<Record<PlaceKey, string>>;

type PlaceEntry = {
  state: string | null;
  city: string | null;
  neighborhood: string | null;
  stateFold: string | null;
  cityFold: string | null;
  neighborhoodFold: string | null;
  cityLabel: string | null;
  cityLabelFold: string | null;
  neighborhoodLabel: string | null;
  neighborhoodLabelFold: string | null;
  activeProperties: number;
};

type ZoneEntry = {
  id: string;
  name: string;
  aliases: string[];
  nameFold: string;
  aliasFolds: string[];
  memberFolds: ZoneMemberFolds[];
};

/** Internal: how a text matched. Only the `zona` retry reads it; the contract never sees it. */
type MatchRoute = { via: 'prefix'; words: readonly string[] } | { via: 'similar' };

type LocationResolution = LocationMatch & { places: PlaceEntry[]; route?: MatchRoute };

const SIMILAR: MatchRoute = { via: 'similar' };

function routed(hit: LocationResolution, route: MatchRoute): LocationResolution {
  return { ...hit, route };
}

/**
 * Shared source: DISTINCT effective places of the account's active properties,
 * with folded values and property count, computed once per query. The set of
 * distinct places is small; the set of properties is not.
 */
export function activePlacesCteSql(accountId: string, scope?: InventoryScope): SQL {
  return sql`active_places as materialized (
    select
      p.state,
      p.city,
      p.neighborhood,
      p.city_label,
      p.neighborhood_label,
      ${foldSql(sql`p.state`)} as state_fold,
      ${foldSql(sql`p.city`)} as city_fold,
      ${foldSql(sql`p.neighborhood`)} as neighborhood_fold,
      ${foldSql(sql`p.city_label`)} as city_label_fold,
      ${foldSql(sql`p.neighborhood_label`)} as neighborhood_label_fold,
      p.active_properties
    from (
      select
        ep.state,
        ep.city,
        ep.neighborhood,
        case when ep.city is null then null
             when ep.state is null then ep.city
             else ep.city || ', ' || ep.state end as city_label,
        case when ep.neighborhood is null then null
             when ep.city is null then ep.neighborhood
             else ep.neighborhood || ', ' || ep.city end as neighborhood_label,
        count(*)::int as active_properties
      from (
        select eff.state, eff.city, eff.neighborhood
        from properties
        left join lateral ${effectivePlaceLateralSql()} as eff on true
        where properties.account_id = ${accountId}
          and properties.active = true
          and ${inventoryScopeSql(scope)}
          and (eff.state is not null or eff.city is not null or eff.neighborhood is not null)
      ) ep
      group by ep.state, ep.city, ep.neighborhood
    ) p
  )`;
}

export function executedRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows?: T[] }).rows ?? [];
}

type RawPlaceRow = {
  state: string | null;
  city: string | null;
  neighborhood: string | null;
  state_fold: string | null;
  city_fold: string | null;
  neighborhood_fold: string | null;
  city_label: string | null;
  city_label_fold: string | null;
  neighborhood_label: string | null;
  neighborhood_label_fold: string | null;
  active_properties: number | string;
};

export async function loadActivePlaces(
  tx: Tx, accountId: string, scope?: InventoryScope,
): Promise<PlaceEntry[]> {
  const result = await tx.execute(sql`
    with ${activePlacesCteSql(accountId, scope)}
    select
      state, city, neighborhood,
      state_fold, city_fold, neighborhood_fold,
      city_label, city_label_fold,
      neighborhood_label, neighborhood_label_fold,
      active_properties
    from active_places
    order by state nulls first, city nulls first, neighborhood nulls first
  `);
  return executedRows<RawPlaceRow>(result).map((row) => ({
    state: row.state,
    city: row.city,
    neighborhood: row.neighborhood,
    stateFold: row.state_fold,
    cityFold: row.city_fold,
    neighborhoodFold: row.neighborhood_fold,
    cityLabel: row.city_label,
    cityLabelFold: row.city_label_fold,
    neighborhoodLabel: row.neighborhood_label,
    neighborhoodLabelFold: row.neighborhood_label_fold,
    activeProperties: Number(row.active_properties),
  }));
}

/** The zones with a member that is one of the given places: the zone member rule, for a scoped search. */
export function zonesOverPlaces(zoneRows: ZoneEntry[], places: PlaceEntry[]): ZoneEntry[] {
  const foldsOf = (place: PlaceEntry) => ({
    state: place.stateFold, city: place.cityFold, neighborhood: place.neighborhoodFold,
  });
  return zoneRows.filter((zone) => zone.memberFolds.some((member) => places.some((place) => {
    const folds = foldsOf(place);
    return PLACE_KEYS.every((key) => member[key] === undefined || folds[key] === member[key]);
  })));
}

export async function loadZones(tx: Tx, accountId: string): Promise<ZoneEntry[]> {
  return tx.select({
    id: zones.id,
    name: zones.name,
    aliases: zones.aliases,
    nameFold: sql<string>`${foldSql(zones.name)}`,
    aliasFolds: sql<string[]>`coalesce(array(
      select ${foldSql(sql`zone_alias.value`)}
      from unnest(${zones.aliases}) with ordinality as zone_alias(value, ord)
      order by zone_alias.ord
    ), '{}')`,
    memberFolds: sql<ZoneMemberFolds[]>`coalesce((
      select jsonb_agg(
        (select jsonb_object_agg(kv.key, ${foldSql(sql`kv.val`)})
         from jsonb_each_text(zone_member.value) as kv(key, val))
        order by zone_member.ord
      )
      from jsonb_array_elements(${zones.members}) with ordinality as zone_member(value, ord)
    ), '[]'::jsonb)`,
  }).from(zones).where(eq(zones.accountId, accountId))
    .orderBy(zones.name, zones.id);
}

async function foldTexts(tx: Tx, accountId: string, texts: readonly string[]): Promise<string[]> {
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

async function similarityScores(
  tx: Tx,
  accountId: string,
  texts: readonly string[],
  candidateValues: readonly string[],
  labelValues: readonly string[],
): Promise<{ candidates: number[][]; labels: number[][] }> {
  const [row] = await tx.select({
    candidates: candidateValues.length === 0
      ? sql<number[][]>`'{}'::float8[][]`
      : sql<number[][]>`coalesce(array(
          select array(
            select similarity(${foldSql(sql`t.value`)}, ${foldSql(sql`c.value`)})::float8
            from jsonb_array_elements_text(${JSON.stringify(candidateValues)}::jsonb)
              with ordinality as c(value, ord)
            order by c.ord
          )
          from jsonb_array_elements_text(${JSON.stringify(texts)}::jsonb)
            with ordinality as t(value, ord)
          order by t.ord
        ), '{}'::float8[][])`,
    labels: labelValues.length === 0
      ? sql<number[][]>`'{}'::float8[][]`
      : sql<number[][]>`coalesce(array(
          select array(
            select similarity(${foldSql(sql`t.value`)}, ${foldSql(sql`l.value`)})::float8
            from jsonb_array_elements_text(${JSON.stringify(labelValues)}::jsonb)
              with ordinality as l(value, ord)
            order by l.ord
          )
          from jsonb_array_elements_text(${JSON.stringify(texts)}::jsonb)
            with ordinality as t(value, ord)
          order by t.ord
        ), '{}'::float8[][])`,
  }).from(accounts).where(eq(accounts.id, accountId)).limit(1);
  const normalize = (matrix: number[][] | undefined) =>
    (matrix ?? []).map((rowScores) => rowScores.map((score) => Number(score)));
  return {
    candidates: normalize(row?.candidates),
    labels: normalize(row?.labels),
  };
}

function zoneMatchesPlace(zone: ZoneEntry, place: PlaceEntry): boolean {
  return zone.memberFolds.some((member) => (
    (member.state === undefined || place.stateFold === member.state)
    && (member.city === undefined || place.cityFold === member.city)
    && (member.neighborhood === undefined || place.neighborhoodFold === member.neighborhood)
  ));
}

function labelOf(place: PlaceEntry, level: PlaceKey): string | null {
  if (level === 'state') return place.state;
  if (level === 'city') return place.cityLabel;
  return place.neighborhoodLabel;
}

function foldedLabelOf(place: PlaceEntry, level: PlaceKey): string | null {
  if (level === 'state') return place.stateFold;
  if (level === 'city') return place.cityLabelFold;
  return place.neighborhoodLabelFold;
}

function foldedNameOf(place: PlaceEntry, level: PlaceKey): string | null {
  if (level === 'state') return place.stateFold;
  if (level === 'city') return place.cityFold;
  return place.neighborhoodFold;
}

function labelsFor(rows: readonly PlaceEntry[], level: PlaceKey): string[] {
  const labels = new Set<string>();
  for (const row of rows) {
    const label = labelOf(row, level);
    if (label !== null) labels.add(label);
  }
  return [...labels].sort();
}

function placeHit(
  rows: PlaceEntry[], level: PlaceKey, text: string,
): LocationResolution {
  return {
    text,
    matched: level,
    names: labelsFor(rows, level),
    suggestions: [],
    places: rows,
  };
}

function zoneHit(zone: ZoneEntry, text: string, places: readonly PlaceEntry[]): LocationResolution {
  return {
    text,
    matched: 'zone',
    names: [zone.name],
    suggestions: [],
    places: places.filter((place) => zoneMatchesPlace(zone, place)),
  };
}

function placeKey(place: PlaceEntry): string {
  return JSON.stringify([place.state, place.city, place.neighborhood]);
}

function uniquePlaces(rows: readonly PlaceEntry[]): PlaceEntry[] {
  const unique = new Map<string, PlaceEntry>();
  for (const row of rows) unique.set(placeKey(row), row);
  return [...unique.values()];
}

function sameCity(a: PlaceEntry, b: PlaceEntry): boolean {
  return a.cityFold === b.cityFold;
}

function isCdmxFold(fold: string | null): boolean {
  return fold !== null && isCdmxWords(placeWords(fold));
}

function cdmxHit(rows: PlaceEntry[], text: string): LocationResolution {
  const stateOnly = rows.some((place) =>
    !isCdmxFold(place.cityFold) && isCdmxFold(place.stateFold));
  if (stateOnly) {
    return {
      text,
      matched: 'state',
      names: labelsFor(rows, 'state'),
      suggestions: [],
      places: rows,
    };
  }
  return placeHit(rows, 'city', text);
}

function expandNeighborhoods(
  hits: readonly PlaceEntry[], places: readonly PlaceEntry[],
): PlaceEntry[] {
  const expanded = new Map<string, PlaceEntry>();
  const add = (place: PlaceEntry) => expanded.set(placeKey(place), place);
  for (const hit of hits) {
    add(hit);
    const nameWords = placeWords(hit.neighborhoodFold ?? '');
    if (nameWords.length === 0) continue;
    for (const place of places) {
      if (place.neighborhoodFold === null || !sameCity(hit, place)) continue;
      if (startsWithWords(placeWords(place.neighborhoodFold), nameWords)) add(place);
    }
  }
  return [...expanded.values()];
}

function neighborhoodHit(
  rows: PlaceEntry[],
  text: string,
  textWords: readonly string[],
  places: readonly PlaceEntry[],
): LocationResolution {
  const included = hasDigitWord(textWords) ? rows : expandNeighborhoods(rows, places);
  return placeHit(included, 'neighborhood', text);
}

function refusedCandidate(
  candidateWords: readonly string[], textWords: readonly string[],
): boolean {
  if (!sameSectionNumbers(candidateWords, textWords)) return true;
  return textWords.length > candidateWords.length
    && containsAllWords(textWords, candidateWords);
}

function resolveWithParents(
  places: readonly PlaceEntry[], textWords: readonly string[],
): { level: PlaceKey; rows: PlaceEntry[]; prefix: boolean } | null {
  if (textWords.length === 0) return null;
  const levels: readonly PlaceKey[] = ['neighborhood', 'city'];
  const sameHits = new Map<PlaceKey, PlaceEntry[]>();
  const startHits = new Map<PlaceKey, PlaceEntry[]>();
  for (const level of levels) {
    const sameRows: PlaceEntry[] = [];
    const startRows: PlaceEntry[] = [];
    for (const place of places) {
      const nameFold = foldedNameOf(place, level);
      if (nameFold === null) continue;
      const nameWords = placeWords(nameFold);
      if (nameWords.length === 0) continue;
      const parentFolds = level === 'neighborhood'
        ? [place.cityFold, place.stateFold]
        : [place.stateFold];
      const parentWords = parentFolds
        .filter((fold): fold is string => fold !== null)
        .map((fold) => placeWords(fold))
        .filter((words) => words.length > 0);
      if (parentWords.length === 0) continue;
      const endRest = stripWordSuffix(textWords, parentWords);
      const startRest = stripWordPrefix(textWords, parentWords);
      const endSame = endRest.length > 0 && sameWords(endRest, nameWords);
      const startSame = startRest.length > 0 && sameWords(startRest, nameWords);
      if (endSame || startSame) {
        sameRows.push(place);
      } else if (endRest.length > 0 && startsWithWords(nameWords, endRest)) {
        startRows.push(place);
      }
    }
    if (sameRows.length > 0) sameHits.set(level, sameRows);
    if (startRows.length > 0) startHits.set(level, startRows);
  }
  for (const level of levels) {
    const rows = sameHits.get(level);
    if (rows) return { level, rows, prefix: false };
  }
  for (const level of levels) {
    const rows = startHits.get(level);
    if (rows) return { level, rows, prefix: true };
  }
  return null;
}

/** One pass: resolve every text against the distinct places and zones in a fixed number of SQL statements. */
async function resolveTexts(
  tx: Tx,
  accountId: string,
  texts: readonly string[],
  places: readonly PlaceEntry[],
  zoneRows: readonly ZoneEntry[],
): Promise<LocationResolution[]> {
  const folds = await foldTexts(tx, accountId, texts);

  const candidateFolded: string[] = [];
  const candidateValues: string[] = [];
  const seenCandidates = new Set<string>();
  const addCandidate = (folded: string | null, raw: string | null) => {
    if (folded === null || raw === null || seenCandidates.has(folded)) return;
    seenCandidates.add(folded);
    candidateFolded.push(folded);
    candidateValues.push(raw);
  };
  for (const zone of zoneRows) {
    addCandidate(zone.nameFold, zone.name);
    zone.aliases.forEach((alias, index) => addCandidate(zone.aliasFolds[index] ?? null, alias));
  }
  for (const place of places) {
    addCandidate(place.stateFold, place.state);
    addCandidate(place.cityFold, place.city);
    addCandidate(place.neighborhoodFold, place.neighborhood);
  }

  const labels = new Set<string>();
  const labelPlainFolds = new Map<string, Set<string>>();
  const addLabel = (label: string | null, plainFold: string | null) => {
    if (label === null) return;
    labels.add(label);
    if (plainFold === null) return;
    const folds = labelPlainFolds.get(label) ?? new Set<string>();
    folds.add(plainFold);
    labelPlainFolds.set(label, folds);
  };
  for (const zone of zoneRows) {
    if (!places.some((place) => zoneMatchesPlace(zone, place))) continue;
    addLabel(zone.name, zone.nameFold);
    for (const aliasFold of zone.aliasFolds) addLabel(zone.name, aliasFold);
  }
  for (const level of PLACE_LEVELS) {
    for (const place of places) {
      addLabel(labelOf(place, level), foldedNameOf(place, level));
    }
  }
  const labelValues = [...labels];

  const scores = await similarityScores(tx, accountId, texts, candidateValues, labelValues);
  const candidateIndex = new Map(candidateFolded.map((folded, index) => [folded, index]));
  const candidateWords = candidateFolded.map((folded) => placeWords(folded));

  return texts.map((text, textIndex) => {
    const textFold = folds[textIndex] ?? '';
    const textWords = placeWords(textFold);

    const exactZone = zoneRows.find((zone) =>
      zone.nameFold === textFold || zone.aliasFolds.includes(textFold));
    if (exactZone) return zoneHit(exactZone, text, places);

    const exactNeighborhoods = places.filter((place) => place.neighborhoodFold === textFold);
    if (exactNeighborhoods.length > 0) {
      return neighborhoodHit(exactNeighborhoods, text, textWords, places);
    }
    const exactCities = places.filter((place) => place.cityFold === textFold);
    const exactStates = places.filter((place) => place.stateFold === textFold);
    if (isCdmxWords(textWords) && (exactCities.length > 0 || exactStates.length > 0)) {
      return cdmxHit(uniquePlaces([...exactCities, ...exactStates]), text);
    }
    if (exactCities.length > 0) return placeHit(exactCities, 'city', text);
    if (exactStates.length > 0) return placeHit(exactStates, 'state', text);

    for (const level of PLACE_LEVELS) {
      const rows = places.filter((place) => foldedLabelOf(place, level) === textFold);
      if (rows.length > 0) return placeHit(rows, level, text);
    }

    if (textWords.length > 0) {
      const sameZone = zoneRows.find((zone) =>
        sameWords(placeWords(zone.nameFold), textWords)
        || zone.aliasFolds.some((alias) => sameWords(placeWords(alias), textWords)));
      if (sameZone) return zoneHit(sameZone, text, places);

      const sameNeighborhoods = places.filter((place) =>
        place.neighborhoodFold !== null
        && sameWords(placeWords(place.neighborhoodFold), textWords));
      if (sameNeighborhoods.length > 0) {
        return neighborhoodHit(sameNeighborhoods, text, textWords, places);
      }
      const sameCities = places.filter((place) =>
        place.cityFold !== null && sameWords(placeWords(place.cityFold), textWords));
      const sameStates = places.filter((place) =>
        place.stateFold !== null && sameWords(placeWords(place.stateFold), textWords));
      if (isCdmxWords(textWords) && (sameCities.length > 0 || sameStates.length > 0)) {
        return cdmxHit(uniquePlaces([...sameCities, ...sameStates]), text);
      }
      if (sameCities.length > 0) return placeHit(sameCities, 'city', text);
      if (sameStates.length > 0) return placeHit(sameStates, 'state', text);
    }

    const parentHit = resolveWithParents(places, textWords);
    if (parentHit) {
      const hit = parentHit.level === 'neighborhood'
        ? neighborhoodHit(parentHit.rows, text, textWords, places)
        : placeHit(parentHit.rows, parentHit.level, text);
      return parentHit.prefix ? routed(hit, { via: 'prefix', words: textWords }) : hit;
    }

    if (textWords.length > 0) {
      for (const level of ['neighborhood', 'city'] as const) {
        const rows = places.filter((place) => {
          const nameFold = foldedNameOf(place, level);
          return nameFold !== null && startsWithWords(placeWords(nameFold), textWords);
        });
        if (rows.length > 0) {
          return routed(placeHit(rows, level, text), { via: 'prefix', words: textWords });
        }
      }
    }

    let best = -Infinity;
    let bestFolded: string[] = [];
    (scores.candidates[textIndex] ?? []).forEach((score, index) => {
      if (score < 0.6) return;
      if (refusedCandidate(candidateWords[index]!, textWords)) return;
      if (score > best) {
        best = score;
        bestFolded = [candidateFolded[index]!];
      } else if (score === best) {
        bestFolded.push(candidateFolded[index]!);
      }
    });
    if (bestFolded.length === 1) {
      const folded = bestFolded[0]!;
      const zone = zoneRows.find((item) =>
        item.nameFold === folded || item.aliasFolds.includes(folded));
      if (zone) return routed(zoneHit(zone, text, places), SIMILAR);
      for (const level of PLACE_LEVELS) {
        const rows = places.filter((place) => foldedNameOf(place, level) === folded);
        if (rows.length > 0) return routed(placeHit(rows, level, text), SIMILAR);
      }
    }

    const textLabelScores = scores.labels[textIndex] ?? [];
    const textCandidateScores = scores.candidates[textIndex] ?? [];
    const suggestions = labelValues
      .map((label, index) => {
        const plainFolds = labelPlainFolds.get(label) ?? new Set<string>();
        let plainScore = 0;
        let contains = false;
        for (const fold of plainFolds) {
          const candidateAt = candidateIndex.get(fold);
          if (candidateAt !== undefined) {
            plainScore = Math.max(plainScore, textCandidateScores[candidateAt] ?? 0);
          }
          if (textWords.length > 0 && containsAllWords(placeWords(fold), textWords)) {
            contains = true;
          }
        }
        const score = Math.max(textLabelScores[index] ?? 0, plainScore);
        return { label, score, qualifies: score >= 0.3 || contains };
      })
      .filter((item) => item.qualifies)
      .sort((a, b) => b.score - a.score || (a.label < b.label ? -1 : 1))
      .slice(0, 3)
      .map((item) => item.label);
    return { text, matched: 'none' as const, names: [], suggestions, places: [] };
  });
}

const ZONA_PREFIX = /^\s*zona\s+(?!de\s)(\S.*)$/i;
const AREA_SUFFIX = /^\s*(?:the\s+)?(\S.*?)\s+(?:area|neighborhood|neighbourhood)\s*$/i;
const MAX_SLASH_PARTS = 4;

/**
 * Sub-texts an unmatched text is retried with: the text without a leading `zona`, the text without a
 * trailing English `area`, `neighborhood` or `neighbourhood` (leading `the` dropped), or its `/` parts.
 */
function retrySubTexts(text: string): { kind: 'zona' | 'area' | 'parts'; texts: string[] } | null {
  const zona = ZONA_PREFIX.exec(text);
  if (zona) return { kind: 'zona', texts: [zona[1]!] };
  const area = AREA_SUFFIX.exec(text);
  if (area) return { kind: 'area', texts: [area[1]!] };
  if (!text.includes('/')) return null;
  const parts = text.split('/').map((part) => part.trim()).filter((part) => part.length > 0);
  return parts.length >= 2 && parts.length <= MAX_SLASH_PARTS ? { kind: 'parts', texts: parts } : null;
}

function neighborhoodParentWords(place: PlaceEntry): string[][] {
  return [place.cityFold, place.stateFold]
    .filter((fold): fold is string => fold !== null)
    .map((fold) => placeWords(fold))
    .filter((words) => words.length > 0);
}

/**
 * A longer neighborhood name ("Rosa Castilla" for "Zona Rosa") and a similar name are refused.
 * The extra words are counted after a trailing city/state is stripped, as the resolver does.
 */
function zonaRetryAccepted(hit: LocationResolution): boolean {
  if (hit.matched === 'none') return false;
  if (!hit.route) return true;
  if (hit.route.via !== 'prefix' || hit.matched !== 'neighborhood') return false;
  const { words } = hit.route;
  const extras: string[][] = [];
  for (const place of hit.places) {
    const nameWords = placeWords(place.neighborhoodFold ?? '');
    const rest = stripWordSuffix(words, neighborhoodParentWords(place));
    if (!startsWithWords(nameWords, rest)) return false;
    extras.push(nameWords.slice(rest.length));
  }
  if (new Set(hit.places.map((place) => place.neighborhoodFold)).size >= 2) return true;
  return extras.every((extra) => extra.every(isDigitWord));
}

/** Resolve every text; unmatched texts with a `zona` prefix, an English `area` suffix or `/` get one retry batch. */
export async function resolveLocations(
  tx: Tx,
  accountId: string,
  texts: readonly string[],
  places: readonly PlaceEntry[],
  zoneRows: readonly ZoneEntry[],
): Promise<LocationResolution[]> {
  const direct = await resolveTexts(tx, accountId, texts, places, zoneRows);
  const retries = new Map<number, { kind: 'zona' | 'area' | 'parts'; start: number; count: number }>();
  const retryTexts: string[] = [];
  direct.forEach((hit, index) => {
    if (hit.matched !== 'none') return;
    const sub = retrySubTexts(hit.text);
    if (!sub) return;
    retries.set(index, { kind: sub.kind, start: retryTexts.length, count: sub.texts.length });
    retryTexts.push(...sub.texts);
  });
  if (retryTexts.length === 0) return direct;

  // Recursion ends: each retry text is strictly shorter than the text it came from.
  const retried = await resolveLocations(tx, accountId, retryTexts, places, zoneRows);
  return direct.map((hit, index) => {
    const retry = retries.get(index);
    if (!retry) return hit;
    const subs = retried.slice(retry.start, retry.start + retry.count);
    if (retry.kind !== 'parts') {
      const sub = subs[0]!;
      return zonaRetryAccepted(sub) ? { ...sub, text: hit.text } : hit;
    }
    // Union only parts that matched at one level; a mixed-level union cannot be one `matched`.
    const matched = subs.filter((sub) => sub.matched !== 'none');
    const level = matched[0]?.matched;
    if (level === undefined || matched.some((sub) => sub.matched !== level)) return hit;
    return {
      text: hit.text,
      matched: level,
      names: [...new Set(matched.flatMap((sub) => sub.names))].sort(),
      suggestions: [],
      places: uniquePlaces(matched.flatMap((sub) => sub.places)),
    };
  });
}

/** One predicate matching a property's effective place tuple against the matched distinct places. */
export function placeTupleMatchSql(
  matched: ReadonlyArray<Pick<PlaceEntry, 'state' | 'city' | 'neighborhood'>>,
  effective: Record<PlaceKey, SQL>,
): SQL {
  const tuples = JSON.stringify(matched.map(({ state, city, neighborhood }) => ({
    state, city, neighborhood,
  })));
  return sql`exists (
    select 1
    from jsonb_array_elements(${tuples}::jsonb) as matched_place(value)
    where ${effective.state} is not distinct from (matched_place.value->>'state')
      and ${effective.city} is not distinct from (matched_place.value->>'city')
      and ${effective.neighborhood} is not distinct from (matched_place.value->>'neighborhood')
  )`;
}
