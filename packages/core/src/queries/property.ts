import {
  propertyGet, propertyList, propertySearch,
  Rollup,
  type LocationMatch,
} from '@temari/contracts';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { foldSql, foldWordsSql } from '../db/fold.ts';
import { properties, propertyOperations, propertySpecs } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import {
  loadActivePlaces, loadZones, placeTupleMatchSql, resolveLocations, zonesOverPlaces,
} from '../inventory/places.ts';
import { effectivePlaceLateralSql, loadProperty, propertyFilters } from '../inventory/property.ts';
import { inventoryScopeIsEmpty, inventoryScopeSql, type InventoryScope } from '../inventory/scope.ts';
import type { Tx } from '../pipeline.ts';
import { encodeCursor, requireCursor } from './cursor.ts';
import type { QueryHandler } from './pipeline.ts';
import { loadLabels } from './property-brief.ts';

const CONTAINER_KINDS = ['building', 'development'] as const;
type Rollup = z.infer<typeof Rollup>;
const CARD_SPEC_KEYS = ['bedrooms', 'bathrooms', 'built_area', 'lot_area'] as const;

/**
 * Read-time rollup over the direct children of buildings/developments, one query for all ids.
 * A child only offers when it is active; prices are the minimum per offer.
 */
export async function rollupFor(
  tx: Tx, accountId: string, ids: readonly string[], scope?: InventoryScope,
): Promise<Map<string, Rollup>> {
  const rollups = new Map<string, Rollup>();
  if (ids.length === 0) return rollups;
  const rows = await tx.select({
    childId: properties.id,
    parentId: properties.parentId,
    active: properties.active,
    type: propertyOperations.type,
    rentalPeriod: propertyOperations.rentalPeriod,
    price: propertyOperations.price,
    priceOnRequest: propertyOperations.priceOnRequest,
    currency: propertyOperations.currency,
    priceBasis: propertyOperations.priceBasis,
  }).from(properties).leftJoin(propertyOperations,
    eq(propertyOperations.propertyId, properties.id),
  ).where(and(
    eq(properties.accountId, accountId),
    inArray(properties.parentId, [...ids]),
    inventoryScopeSql(scope),
  ));

  type Acc = {
    ids: Set<string>;
    availableIds: Set<string>;
    prices: Map<string, Rollup['from_prices'][number]>;
  };
  const accs = new Map<string, Acc>();

  for (const row of rows) {
    const parent = row.parentId!;
    const acc = accs.get(parent) ?? {
      ids: new Set<string>(), availableIds: new Set<string>(), prices: new Map(),
    };
    accs.set(parent, acc);
    acc.ids.add(row.childId);
    if (row.active) acc.availableIds.add(row.childId);
    if (!row.active || row.type === null || row.currency === null) continue;
    // an on-request operation never feeds a from-price (docs/domains/properties.md)
    if (row.priceOnRequest) continue;
    const key = `${row.type}|${row.rentalPeriod}|${row.currency}|${row.priceBasis}`;
    const price = Number(row.price);
    const current = acc.prices.get(key);
    if (current) {
      current.price = Math.min(current.price, price);
    } else {
      acc.prices.set(key, {
        type: row.type as 'sale' | 'rental',
        rental_period: row.rentalPeriod as 'month' | 'week' | 'night' | null,
        price,
        currency: row.currency,
        price_basis: row.priceBasis as 'total' | 'per_m2',
      });
    }
  }

  for (const [parent, acc] of accs) {
    rollups.set(parent, {
      units_total: acc.ids.size,
      units_available: acc.availableIds.size,
      from_prices: [...acc.prices.values()],
    });
  }
  return rollups;
}

const Cursor = z.object({ updated_at: z.iso.datetime(), id: z.uuid() });

/** Rollup for a container kind, else null: the one rule both get and brief share. */
export async function containerRollup(
  tx: Tx, accountId: string, row: { id: string; kind: string }, scope?: InventoryScope,
): Promise<Rollup | null> {
  return (CONTAINER_KINDS as readonly string[]).includes(row.kind)
    ? (await rollupFor(tx, accountId, [row.id], scope)).get(row.id)
      ?? { units_total: 0, units_available: 0, from_prices: [] }
    : null;
}

export const propertyGetHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertyGet.input.parse(input);
  const found = await loadProperty(tx, ctx.accountId!, parsed.property_id, ctx.inventoryScope);
  if (!found) throw new CommandError('not_found', 'property_not_found');
  const { row } = found;
  const rollup = await containerRollup(tx, ctx.accountId, row, ctx.inventoryScope);
  return {
    rollup,
    id: row.id,
    parent_id: row.parentId,
    project_id: row.projectId,
    kind: row.kind,
    use: row.use,
    subtype: row.subtype,
    name: row.name,
    description: row.description,
    active: row.active,
    ref_source: row.refSource,
    ref_id: row.refId,
    ...(parsed.include_metadata === true ? { metadata: row.metadata } : {}),
    tags: row.tags,
    media: row.media,
    location: {
      latitude: found.location.latitude,
      longitude: found.location.longitude,
      state: found.places.state,
      city: found.places.city,
      neighborhood: found.places.neighborhood,
      address: found.location.address,
      address_private: found.location.address_private,
    },
    location_inherited: found.location.inherited,
    places_inherited: found.places.inherited,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    delivery: found.delivery.stage === null ? null : {
      stage: found.delivery.stage,
      date: found.delivery.date,
      date_precision: found.delivery.date_precision,
      finish: found.delivery.finish,
      inherited: found.delivery.inherited,
    },
    financials: { operations: found.operations, charges: found.charges },
    specs: found.specs,
  };
};

export const propertyListHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertyList.input.parse(input);
  const where = propertyFilters(ctx.accountId!, parsed, ctx.inventoryScope);
  if (parsed.cursor) {
    const cursor = requireCursor(Cursor, parsed.cursor);
    where.push(sql`(properties.updated_at, properties.id) < (
      ${cursor.updated_at}::timestamptz, ${cursor.id}::uuid
    )`);
  }

  const rows = await tx.select({
    id: properties.id,
    parentId: properties.parentId,
    projectId: properties.projectId,
    kind: properties.kind,
    use: properties.use,
    subtype: properties.subtype,
    name: properties.name,
    description: properties.description,
    active: properties.active,
    refSource: properties.refSource,
    refId: properties.refId,
    metadata: properties.metadata,
    tags: properties.tags,
    latitude: properties.latitude,
    longitude: properties.longitude,
    state: properties.state,
    city: properties.city,
    neighborhood: properties.neighborhood,
    address: properties.address,
    addressIsPrivate: properties.addressIsPrivate,
    createdAt: properties.createdAt,
    updatedAt: properties.updatedAt,
    cursorUpdatedAt: sql<string>`to_char(${properties.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  }).from(properties).where(and(...where))
    .orderBy(desc(properties.updatedAt), desc(properties.id))
    .limit(parsed.limit + 1);

  const page = rows.slice(0, parsed.limit);
  const last = page.at(-1);
  const containerIds = page
    .filter((row) => (CONTAINER_KINDS as readonly string[]).includes(row.kind))
    .map((row) => row.id);
  const rollups = await rollupFor(tx, ctx.accountId, containerIds, ctx.inventoryScope);
  return {
    items: page.map((row) => ({
      rollup: (CONTAINER_KINDS as readonly string[]).includes(row.kind)
        ? rollups.get(row.id) ?? EMPTY_ROLLUP
        : null,
      id: row.id,
      parent_id: row.parentId,
      project_id: row.projectId,
      kind: row.kind,
      use: row.use,
      subtype: row.subtype,
      name: row.name,
      description: row.description,
      active: row.active,
      ref_source: row.refSource,
      ref_id: row.refId,
      ...(parsed.include_metadata === true ? { metadata: row.metadata } : {}),
      tags: row.tags,
      location: {
        latitude: row.latitude,
        longitude: row.longitude,
        state: row.state,
        city: row.city,
        neighborhood: row.neighborhood,
        address: row.address,
        address_private: row.addressIsPrivate,
      },
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    })),
    next_cursor: rows.length > parsed.limit && last
      ? encodeCursor({ updated_at: last.cursorUpdatedAt, id: last.id })
      : null,
  };
};

/** Operations on `prop` (a properties id reference) that answer the caller's offer filters. */
function operationMatch(
  propRef: SQL | typeof properties.id, parsed: z.infer<typeof propertySearch.input>,
): SQL {
  const conds: SQL[] = [sql`o.property_id = ${propRef}`];
  if (parsed.operation) conds.push(sql`o.type = ${parsed.operation}`);
  if (parsed.rental_period) conds.push(sql`o.rental_period = ${parsed.rental_period}`);
  if (parsed.price_min !== undefined || parsed.price_max !== undefined) {
    conds.push(sql`o.price is not null`);
  }
  if (parsed.price_min !== undefined) conds.push(sql`o.price >= ${parsed.price_min}`);
  if (parsed.price_max !== undefined) conds.push(sql`o.price <= ${parsed.price_max}`);
  if (parsed.currency) conds.push(sql`o.currency = ${parsed.currency}`);
  return sql`exists (select 1 from property_operations o where ${and(...conds)})`;
}

const EMPTY_ROLLUP: Rollup = { units_total: 0, units_available: 0, from_prices: [] };

export const propertySearchHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertySearch.input.parse(input);
  const accountId = ctx.accountId;
  const { label } = await loadLabels(tx, accountId, ctx.country);
  const where: SQL[] = [
    eq(properties.accountId, accountId),
    eq(properties.active, true),
    inventoryScopeSql(ctx.inventoryScope),
  ];
  if (parsed.kind) where.push(eq(properties.kind, parsed.kind));
  if (parsed.subtype) where.push(eq(properties.subtype, parsed.subtype));
  if (parsed.use) where.push(eq(properties.use, parsed.use));
  if (parsed.bedrooms_min !== undefined) {
    where.push(sql`exists (select 1 from property_specs s where s.property_id = ${properties.id}
      and s.scope = 'unit' and s.key = 'bedrooms' and s.value_number >= ${parsed.bedrooms_min})`);
  }
  if (parsed.project_id) {
    where.push(sql`(${properties.projectId} = ${parsed.project_id} or exists (
      select 1 from properties root
      where root.id = ${properties.parentId} and root.account_id = ${accountId}
        and root.project_id = ${parsed.project_id}))`);
  }
  if (parsed.operation || parsed.rental_period !== undefined || parsed.price_min !== undefined
    || parsed.price_max !== undefined || parsed.currency) {
    // a container matches offer filters through its available children as well as its own operations
    where.push(sql`(${operationMatch(properties.id, parsed)} or (
      ${properties.kind} in ('building', 'development') and exists (
        select 1 from properties child
        where child.parent_id = ${properties.id} and child.account_id = ${accountId}
          and child.active = true
          and ${operationMatch(sql`child.id`, parsed)})))`);
  }

  // shortcut: no geometry, radius or map search; add PostGIS when a host needs distance.
  let locationResults: LocationMatch[] | undefined;
  if (parsed.locations) {
    const [places, zoneRows] = await Promise.all([
      loadActivePlaces(tx, accountId, ctx.inventoryScope),
      loadZones(tx, accountId),
    ]);
    // a zone with no member place inside the scope is not a place the search can name
    const scopedZones = inventoryScopeIsEmpty(ctx.inventoryScope) ? zoneRows : zonesOverPlaces(zoneRows, places);
    const resolutions = await resolveLocations(tx, accountId, parsed.locations, places, scopedZones);
    locationResults = resolutions.map(({ text, matched, names, suggestions }) => ({
      text, matched, names, suggestions,
    }));
    const matchedPlaces = new Map<string, {
      state: string | null; city: string | null; neighborhood: string | null;
    }>();
    for (const resolution of resolutions) {
      for (const place of resolution.places) {
        matchedPlaces.set(
          JSON.stringify([place.state, place.city, place.neighborhood]),
          place,
        );
      }
    }
    if (matchedPlaces.size === 0) {
      return {
        items: [],
        locations: locationResults,
        ...(parsed.name === undefined ? {} : { name_match: 'none' as const }),
      };
    }
    where.push(placeTupleMatchSql([...matchedPlaces.values()], {
      state: sql<string | null>`place.state`,
      city: sql<string | null>`place.city`,
      neighborhood: sql<string | null>`place.neighborhood`,
    }));
  }
  const runRows = async (nameWhere?: SQL, order: SQL[] = []) =>
    tx.select({
      id: properties.id,
      name: properties.name,
      kind: properties.kind,
      subtype: properties.subtype,
      use: properties.use,
      address: properties.address,
      addressIsPrivate: properties.addressIsPrivate,
      state: sql<string | null>`place.state`,
      city: sql<string | null>`place.city`,
      neighborhood: sql<string | null>`place.neighborhood`,
      deliveryStage: properties.deliveryStage,
      mediaCount: sql<number>`jsonb_array_length(${properties.media})::int`,
    }).from(properties)
      .leftJoinLateral(sql`${effectivePlaceLateralSql()} as place`, sql`true`)
      .where(and(...where, ...(nameWhere ? [nameWhere] : [])))
      .orderBy(...order, desc(properties.updatedAt), desc(properties.id))
      .limit(parsed.limit);

  let rows: Awaited<ReturnType<typeof runRows>>;
  let nameMatch: 'exact' | 'similar' | 'none' | undefined;
  if (parsed.name === undefined) {
    rows = await runRows();
  } else {
    const query = foldSql(parsed.name);
    let exact = await runRows(sql`strpos(${foldSql(properties.name)}, ${query}) > 0`);
    // the home-name rule (punctuation, ordinal marks) only when the plain text finds nothing and is long enough
    const ruled = foldWordsSql(parsed.name);
    if (exact.length === 0) {
      exact = await runRows(sql`char_length(${ruled}) >= 4 and strpos(${foldWordsSql(properties.name)}, ${ruled}) > 0`);
    }
    if (exact.length > 0) {
      rows = exact;
      nameMatch = 'exact';
    } else {
      // swapped letters ("robel" / "roble"): a 4+ char word of the text with the same letters as a home word
      const letters = (word: SQL) => sql`(select string_agg(ch, '' order by ch) from string_to_table(${word}, null) as c(ch))`;
      const score = sql`strict_word_similarity(${query}, ${foldSql(properties.name)})`;
      const sameLetters = sql`exists (select 1 from string_to_table(${query}, ' ') as q(w), string_to_table(${foldSql(properties.name)}, ' ') as n(w)
        where char_length(q.w) >= 4 and q.w <> n.w and ${letters(sql`q.w`)} = ${letters(sql`n.w`)})`;
      rows = await runRows(sql`(${score} >= 0.5 or ${sameLetters})`, [desc(sql`${score} >= 0.5`), desc(score)]);
      nameMatch = rows.length > 0 ? 'similar' : 'none';
    }
  }
  const ids = rows.map((row) => row.id);
  const containerIds = rows
    .filter((row) => (CONTAINER_KINDS as readonly string[]).includes(row.kind))
    .map((row) => row.id);

  const [ops, specs, rollups] = await Promise.all([
    ids.length ? tx.select().from(propertyOperations)
      .where(and(eq(propertyOperations.accountId, accountId), inArray(propertyOperations.propertyId, ids))) : [],
    ids.length ? tx.select().from(propertySpecs)
      .where(and(
        eq(propertySpecs.accountId, accountId),
        inArray(propertySpecs.propertyId, ids),
        eq(propertySpecs.scope, 'unit'),
        inArray(propertySpecs.key, [...CARD_SPEC_KEYS]),
      )) : [],
    rollupFor(tx, accountId, containerIds, ctx.inventoryScope),
  ]);
  const opsById = new Map<string, Array<{
    type: string; price: number | null; price_on_request: boolean; currency: string;
    price_basis: string; rental_period: string | null;
  }>>();
  for (const op of ops) {
    const list = opsById.get(op.propertyId) ?? [];
    list.push({
      type: op.type, price: op.price !== null ? Number(op.price) : null,
      price_on_request: op.priceOnRequest,
      currency: op.currency,
      price_basis: op.priceBasis, rental_period: op.rentalPeriod,
    });
    opsById.set(op.propertyId, list);
  }
  const specsById = new Map<string, Record<(typeof CARD_SPEC_KEYS)[number], number | null>>();
  for (const spec of specs) {
    const card = specsById.get(spec.propertyId) ?? {
      bedrooms: null, bathrooms: null, built_area: null, lot_area: null,
    };
    if ((CARD_SPEC_KEYS as readonly string[]).includes(spec.key) && spec.valueNumber !== null) {
      card[spec.key as (typeof CARD_SPEC_KEYS)[number]] = Number(spec.valueNumber);
    }
    specsById.set(spec.propertyId, card);
  }

  return {
    ...(locationResults === undefined ? {} : { locations: locationResults }),
    ...(nameMatch === undefined ? {} : { name_match: nameMatch }),
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      kind_label: label(`kind.${row.kind}`),
      subtype: row.subtype,
      subtype_label: row.subtype ? label(`subtype.${row.kind}.${row.subtype}`) : null,
      use: row.use,
      use_label: row.use ? label(`use.${row.use}`) : null,
      address: row.addressIsPrivate ? null : row.address,
      place: {
        state: row.state,
        city: row.city,
        neighborhood: row.neighborhood,
      },
      delivery_stage: row.deliveryStage,
      delivery_stage_label: row.deliveryStage
        ? label(`delivery_stage.${row.deliveryStage}`)
        : null,
      operations: (opsById.get(row.id) ?? []).map((operation) => ({
        ...operation,
        type_label: label(`operation.${operation.type}`),
        price_label: operation.price_on_request ? label('operation.price_on_request') : null,
        rental_period_label: operation.rental_period
          ? label(`rental_period.${operation.rental_period}`)
          : null,
      })),
      specs: specsById.get(row.id) ?? { bedrooms: null, bathrooms: null, built_area: null, lot_area: null },
      media_count: row.mediaCount,
      rollup: (CONTAINER_KINDS as readonly string[]).includes(row.kind)
        ? rollups.get(row.id) ?? EMPTY_ROLLUP
        : null,
    })),
  };
};
