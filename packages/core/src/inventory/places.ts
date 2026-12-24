import type { LocationMatch } from '@temari/contracts';
import { eq, sql, type SQL } from 'drizzle-orm';
import { foldSql } from '../db/fold.ts';
import { accounts, zones } from '../db/schema.ts';
import type { Tx } from '../pipeline.ts';
import { effectivePlaceLateralSql } from './property.ts';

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

type LocationResolution = LocationMatch & { places: PlaceEntry[] };

/**
 * Shared source: DISTINCT effective places of the account's active properties,
 * with folded values and property count, computed once per query. The set of
 * distinct places is small; the set of properties is not.
 */
export function activePlacesCteSql(accountId: string): SQL {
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

export async function loadActivePlaces(tx: Tx, accountId: string): Promise<PlaceEntry[]> {
  const result = await tx.execute(sql`
    with ${activePlacesCteSql(accountId)}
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

/** Resolve every text against the distinct places and zones in a fixed number of SQL statements. */
export async function resolveLocations(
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
  for (const zone of zoneRows) {
    if (places.some((place) => zoneMatchesPlace(zone, place))) labels.add(zone.name);
  }
  for (const level of PLACE_LEVELS) {
    for (const place of places) {
      const label = labelOf(place, level);
      if (label !== null) labels.add(label);
    }
  }
  const labelValues = [...labels];

  const scores = await similarityScores(tx, accountId, texts, candidateValues, labelValues);

  return texts.map((text, textIndex) => {
    const textFold = folds[textIndex] ?? '';
    const exactZone = zoneRows.find((zone) =>
      zone.nameFold === textFold || zone.aliasFolds.includes(textFold));
    if (exactZone) return zoneHit(exactZone, text, places);

    for (const level of PLACE_LEVELS) {
      const rows = places.filter((place) => foldedNameOf(place, level) === textFold);
      if (rows.length > 0) return placeHit(rows, level, text);
    }
    for (const level of PLACE_LEVELS) {
      const rows = places.filter((place) => foldedLabelOf(place, level) === textFold);
      if (rows.length > 0) return placeHit(rows, level, text);
    }

    let best = -Infinity;
    let bestFolded: string[] = [];
    (scores.candidates[textIndex] ?? []).forEach((score, index) => {
      if (score < 0.6) return;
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
      if (zone) return zoneHit(zone, text, places);
      for (const level of PLACE_LEVELS) {
        const rows = places.filter((place) => foldedNameOf(place, level) === folded);
        if (rows.length > 0) return placeHit(rows, level, text);
      }
    }

    const textLabelScores = scores.labels[textIndex] ?? [];
    const suggestions = labelValues
      .map((label, index) => ({ label, score: textLabelScores[index] ?? 0 }))
      .filter((item) => item.score >= 0.3)
      .sort((a, b) => b.score - a.score || (a.label < b.label ? -1 : 1))
      .slice(0, 3)
      .map((item) => item.label);
    return { text, matched: 'none' as const, names: [], suggestions, places: [] };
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
