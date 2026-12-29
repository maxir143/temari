import {
  parentKindAllowed, projectMemberAllowed, propertyUpsert,
  type PropertyKind,
} from '@temari/contracts';
import { and, asc, eq, getTableColumns, gte, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db/client.ts';
import {
  projects, properties, propertyCharges, propertyChanges, propertyOperations, propertySpecs,
} from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata, mergeMetadata } from '../metadata.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { canonicalHash } from '../serialization.ts';
import { inventoryScopeSql, type InventoryScope } from './scope.ts';

type UpsertInput = z.infer<typeof propertyUpsert.input>;
type ChangeRow = Omit<typeof propertyChanges.$inferInsert, 'id' | 'accountId' | 'propertyId'>;
type PriceOp = {
  type: string; rental_period: string | null; price: string | null;
  price_on_request: boolean; currency: string;
};

/** One change per operation (type and rental period) whose amount, currency or on-request flag moved. */
function priceChangeRows(before: PriceOp[], after: PriceOp[]): ChangeRow[] {
  const snapshot = (op: PriceOp) => ({
    amount: op.price === null ? null : Number(op.price),
    currency: op.currency,
    on_request: op.price_on_request,
  });
  const key = (op: PriceOp) => `${op.type}|${op.rental_period ?? ''}`;
  const old = new Map(before.map((op) => [key(op), op]));
  const next = new Map(after.map((op) => [key(op), op]));
  const rows: ChangeRow[] = [];
  for (const k of new Set([...old.keys(), ...next.keys()])) {
    const prior = old.get(k);
    const current = next.get(k);
    const oldValue = prior ? snapshot(prior) : null;
    const newValue = current ? snapshot(current) : null;
    if (canonicalHash(oldValue) === canonicalHash(newValue)) continue;
    const ref = (current ?? prior)!;
    rows.push({
      field: 'price', operation: ref.type, rentalPeriod: ref.rental_period, oldValue, newValue,
    });
  }
  return rows;
}

/** The delivery fields a change row records: stage, date and precision (finish is not tracked). */
function deliveryValue(delivery: {
  stage: string | null; date: string | null; date_precision: string | null;
} | null) {
  return delivery === null || delivery.stage === null
    ? null
    : { stage: delivery.stage, date: delivery.date, date_precision: delivery.date_precision };
}

async function validateParentAndProject(
  tx: Tx, accountId: string, input: Pick<UpsertInput, 'parent_id' | 'project_id' | 'kind'>,
): Promise<void> {
  if (input.parent_id) {
    const [parent] = await tx.select({ kind: properties.kind }).from(properties).where(and(
      eq(properties.id, input.parent_id),
      eq(properties.accountId, accountId),
    )).limit(1);
    if (!parent || !parentKindAllowed(input.kind, parent.kind as PropertyKind)) {
      throw new CommandError('invalid_input', 'invalid_parent');
    }
  }
  if (input.project_id) {
    // membership is structural: a unit is never a member, with or without a project row
    if (!projectMemberAllowed(input.kind, Boolean(input.parent_id))) {
      throw new CommandError('invalid_input', 'invalid_project_member');
    }
    const [project] = await tx.select({ id: projects.id }).from(projects).where(and(
      eq(projects.id, input.project_id),
      eq(projects.accountId, accountId),
    )).limit(1);
    if (!project) throw new CommandError('invalid_input', 'project_not_found');
  }
}

type Result = {
  output: z.infer<typeof propertyUpsert.output>;
  events: EmittedEvent[];
};

/**
 * The only writer of inventory state. Callers send a neutral patch; dedupe,
 * child moves and side effects stay inside this module.
 */
export async function upsertProperty(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');

  const ref = input.ref_source !== undefined && input.ref_id !== undefined
    ? { source: input.ref_source, id: input.ref_id }
    : null;
  const lifecycleScope = (input.observed_scope ?? 'detail') === 'lifecycle';
  const observed = input.observed_at ? new Date(input.observed_at) : null;

  let propertyId = input.property_id ?? null;
  let refOwnerId: string | null = null;
  if (ref) {
    // Lock the ref owner so a concurrent writer cannot attach the same ref elsewhere.
    const [owner] = await tx.select({ id: properties.id }).from(properties).where(and(
      eq(properties.accountId, accountId),
      eq(properties.refSource, ref.source),
      eq(properties.refId, ref.id),
    )).limit(1).for('update');
    refOwnerId = owner?.id ?? null;
    if (!propertyId && refOwnerId) propertyId = refOwnerId;
  }
  if (!propertyId) return createProperty(tx, input, ctx);

  // Locked before every read below: two concurrent writes must serialize so a
  // tied charge cannot survive the removal of its operation (docs rule).
  const [existing] = await tx.select().from(properties).where(and(
    eq(properties.id, propertyId),
    eq(properties.accountId, accountId),
  )).limit(1).for('update');
  if (!existing) throw new CommandError('not_found', 'property_not_found');

  const clock = lifecycleScope ? existing.lifecycleObservedAt : existing.detailObservedAt;
  if (observed && clock && observed < clock) {
    return {
      output: {
        property_id: propertyId, created: false, updated: false,
        operations_written: 0, charges_written: 0, specs_written: 0,
      },
      events: [],
    };
  }

  // Validate the parent that will persist: an update never rewrites parent_id, so a
  // stored parent still constrains the project membership being assigned.
  await validateParentAndProject(tx, accountId, {
    ...input,
    parent_id: existing.parentId ?? input.parent_id,
  });

  const fields: string[] = [];
  const changes: ChangeRow[] = [];
  const patch: Partial<typeof properties.$inferInsert> = {};
  if (existing.kind !== input.kind) throw new CommandError('invalid_input', 'kind_is_immutable');
  if (!lifecycleScope && existing.name !== input.name) {
    patch.name = input.name; fields.push('name');
  }
  const activeStale = input.active !== undefined && existing.lifecycleObservedAt !== null
    && observed !== null && observed < existing.lifecycleObservedAt;
  if (input.active !== undefined && !activeStale && existing.active !== input.active) {
    patch.active = input.active; fields.push('active');
    changes.push({ field: 'active', oldValue: existing.active, newValue: input.active });
  }
  if (!lifecycleScope) {
    if (Object.hasOwn(input, 'use') && existing.use !== input.use) {
      patch.use = input.use ?? null; fields.push('use');
    }
    if (Object.hasOwn(input, 'subtype') && existing.subtype !== input.subtype) {
      patch.subtype = input.subtype ?? null; fields.push('subtype');
    }
    if (Object.hasOwn(input, 'description') && existing.description !== input.description) {
      patch.description = input.description ?? null; fields.push('description');
    }
    if (Object.hasOwn(input, 'project_id') && existing.projectId !== input.project_id) {
      patch.projectId = input.project_id ?? null; fields.push('project_id');
    }
    if (input.media !== undefined) {
      if (canonicalHash(existing.media ?? []) !== canonicalHash(input.media)) {
        patch.media = input.media;
        fields.push('media');
      }
    }
    const location = input.location;
    if (location) {
      let locationChanged = false;
      if (Object.hasOwn(location, 'latitude')
        && (existing.latitude !== location.latitude
          || existing.longitude !== location.longitude)) {
        patch.latitude = location.latitude ?? null;
        patch.longitude = location.longitude ?? null;
        locationChanged = true;
      }
      if (Object.hasOwn(location, 'state')
        && existing.state !== (location.state ?? null)) {
        patch.state = location.state ?? null; locationChanged = true;
      }
      if (Object.hasOwn(location, 'city')
        && existing.city !== (location.city ?? null)) {
        patch.city = location.city ?? null; locationChanged = true;
      }
      if (Object.hasOwn(location, 'neighborhood')
        && existing.neighborhood !== (location.neighborhood ?? null)) {
        patch.neighborhood = location.neighborhood ?? null; locationChanged = true;
      }
      if (Object.hasOwn(location, 'address')
        && existing.address !== (location.address ?? null)) {
        patch.address = location.address ?? null; locationChanged = true;
      }
      if (Object.hasOwn(location, 'address_private')
        && existing.addressIsPrivate !== location.address_private) {
        patch.addressIsPrivate = location.address_private; locationChanged = true;
      }
      if (locationChanged) fields.push('location');
    }
    if (Object.hasOwn(input, 'delivery') && input.delivery !== undefined) {
      const next = input.delivery === null ? null : {
        stage: input.delivery.stage,
        date: input.delivery.date ?? null,
        date_precision: input.delivery.date_precision ?? (input.delivery.date != null ? 'day' : null),
        finish: input.delivery.finish ?? null,
      };
      const current = {
        stage: existing.deliveryStage,
        date: existing.deliveryDate,
        date_precision: existing.deliveryDatePrecision,
        finish: existing.deliveryFinish,
      };
      if (canonicalHash(current) !== canonicalHash(next)) {
        patch.deliveryStage = next?.stage ?? null;
        patch.deliveryDate = next?.date ?? null;
        patch.deliveryDatePrecision = next?.date_precision ?? null;
        patch.deliveryFinish = next?.finish ?? null;
        fields.push('delivery');
        const before = deliveryValue(current);
        const after = deliveryValue(next);
        if (canonicalHash(before) !== canonicalHash(after)) {
          changes.push({ field: 'delivery', oldValue: before, newValue: after });
        }
      }
    }
    if (input.tags !== undefined && canonicalHash(existing.tags) !== canonicalHash(input.tags)) {
      patch.tags = input.tags; fields.push('tags');
    }
  }
  let finalRefSource = existing.refSource;
  let finalRefId = existing.refId;
  if (ref) {
    if (refOwnerId && refOwnerId !== propertyId) {
      throw new CommandError('invalid_input', 'property_ref_mismatch');
    }
    if (existing.refSource !== null || existing.refId !== null) {
      if (existing.refSource !== ref.source || existing.refId !== ref.id) {
        throw new CommandError('invalid_input', 'property_ref_mismatch');
      }
    } else {
      patch.refSource = ref.source;
      patch.refId = ref.id;
      fields.push('ref_source', 'ref_id');
    }
    finalRefSource = ref.source;
    finalRefId = ref.id;
  }
  if (input.metadata !== undefined) {
    const stored = existing.metadata ?? {};
    const merged = mergeMetadata(stored, input.metadata);
    if (JSON.stringify(merged) !== JSON.stringify(stored)) {
      patch.metadata = merged;
      fields.push('metadata');
    }
  }
  if (observed) {
    if (lifecycleScope) {
      if (existing.lifecycleObservedAt?.getTime() !== observed.getTime()) {
        patch.lifecycleObservedAt = observed;
      }
    } else if (existing.detailObservedAt?.getTime() !== observed.getTime()) {
      patch.detailObservedAt = observed;
    }
  }

  let operationsWritten = 0;
  if (!lifecycleScope && input.financials?.operations) {
    const next = input.financials.operations.map((op) => ({
      type: op.type, price: op.price !== undefined ? String(op.price) : null,
      price_on_request: op.price_on_request,
      currency: op.currency,
      price_basis: op.price_basis,
      rental_period: op.type === 'rental' ? op.rental_period ?? 'month' : null,
      includes: op.includes ?? [], financing: op.financing ?? [],
      terms: op.terms ?? null,
    })).sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    const current = (await tx.select({
      type: propertyOperations.type, price: propertyOperations.price,
      priceOnRequest: propertyOperations.priceOnRequest,
      currency: propertyOperations.currency, priceBasis: propertyOperations.priceBasis,
      rentalPeriod: propertyOperations.rentalPeriod,
      includes: propertyOperations.includes, financing: propertyOperations.financing,
      terms: propertyOperations.terms,
    }).from(propertyOperations).where(and(
      eq(propertyOperations.propertyId, propertyId), eq(propertyOperations.accountId, accountId),
    )).orderBy(asc(propertyOperations.type), asc(propertyOperations.rentalPeriod)))
      .map((row) => ({
        type: row.type, price: row.price !== null ? String(Number(row.price)) : null,
        price_on_request: row.priceOnRequest,
        currency: row.currency,
        price_basis: row.priceBasis, rental_period: row.rentalPeriod,
        includes: row.includes, financing: row.financing, terms: row.terms,
      }))
      .sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    if (canonicalHash(current) !== canonicalHash(next)) {
      changes.push(...priceChangeRows(current, next));
      await tx.delete(propertyOperations).where(and(
        eq(propertyOperations.propertyId, propertyId), eq(propertyOperations.accountId, accountId),
      ));
      if (next.length > 0) {
        await tx.insert(propertyOperations).values(next.map((op) => ({
          id: newId(), accountId, propertyId,
          type: op.type, price: op.price, priceOnRequest: op.price_on_request,
          currency: op.currency, priceBasis: op.price_basis, rentalPeriod: op.rental_period,
          includes: op.includes, financing: op.financing, terms: op.terms,
        })));
      }
      fields.push('financials');
      operationsWritten = next.length;
    }
  }

  let chargesWritten = 0;
  if (!lifecycleScope && input.financials?.charges) {
    const next = input.financials.charges.map((charge) => ({
      kind: charge.kind, amount: String(charge.amount), currency: charge.currency,
      period: charge.period, operation_type: charge.operation ?? null,
    })).sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    const current = (await tx.select({
      kind: propertyCharges.kind, amount: propertyCharges.amount,
      currency: propertyCharges.currency, period: propertyCharges.period,
      operationType: propertyCharges.operationType,
    }).from(propertyCharges).where(and(
      eq(propertyCharges.propertyId, propertyId), eq(propertyCharges.accountId, accountId),
    ))).map((row) => ({
      kind: row.kind, amount: String(Number(row.amount)), currency: row.currency,
      period: row.period, operation_type: row.operationType,
    })).sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    if (canonicalHash(current) !== canonicalHash(next)) {
      await tx.delete(propertyCharges).where(and(
        eq(propertyCharges.propertyId, propertyId), eq(propertyCharges.accountId, accountId),
      ));
      if (next.length > 0) {
        await tx.insert(propertyCharges).values(next.map((charge) => ({
          id: newId(), accountId, propertyId,
          kind: charge.kind, amount: charge.amount, currency: charge.currency,
          period: charge.period, operationType: charge.operation_type,
        })));
      }
      fields.push('charges');
      chargesWritten = next.length;
    }
  }
  // A tied charge must match an operation the property still offers after the write;
  // throwing here rolls the whole command back, operations included.
  if (!lifecycleScope && input.financials) {
    const [types, tied] = await Promise.all([
      tx.selectDistinct({ type: propertyOperations.type }).from(propertyOperations).where(and(
        eq(propertyOperations.propertyId, propertyId), eq(propertyOperations.accountId, accountId),
      )),
      tx.select({ operationType: propertyCharges.operationType }).from(propertyCharges).where(and(
        eq(propertyCharges.propertyId, propertyId), eq(propertyCharges.accountId, accountId),
      )),
    ]);
    const offered = new Set(types.map((row) => row.type));
    for (const charge of tied) {
      if (charge.operationType && !offered.has(charge.operationType)) {
        throw new CommandError('invalid_input', 'charge_operation_missing');
      }
    }
  }

  let specsWritten = 0;
  if (!lifecycleScope && input.specs) {
    const next = input.specs.map((spec) => ({
      scope: spec.scope, key: spec.key,
      valueText: typeof spec.value === 'string' ? spec.value : null,
      valueNumber: typeof spec.value === 'number' ? String(spec.value) : null,
      valueBoolean: typeof spec.value === 'boolean' ? spec.value : null,
      unit: spec.unit ?? null,
    })).sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    const current = (await tx.select({
      scope: propertySpecs.scope, key: propertySpecs.key,
      valueText: propertySpecs.valueText, valueNumber: propertySpecs.valueNumber,
      valueBoolean: propertySpecs.valueBoolean, unit: propertySpecs.unit,
    }).from(propertySpecs).where(and(
      eq(propertySpecs.propertyId, propertyId), eq(propertySpecs.accountId, accountId),
    )).orderBy(asc(propertySpecs.scope), asc(propertySpecs.key)))
      .map((row) => ({
        scope: row.scope, key: row.key, valueText: row.valueText,
        valueNumber: row.valueNumber === null ? null : String(Number(row.valueNumber)),
        valueBoolean: row.valueBoolean, unit: row.unit,
      }))
      .sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    if (canonicalHash(current) !== canonicalHash(next)) {
      await tx.delete(propertySpecs).where(and(
        eq(propertySpecs.propertyId, propertyId), eq(propertySpecs.accountId, accountId),
      ));
      if (next.length > 0) {
        await tx.insert(propertySpecs).values(next.map((spec) => ({
          id: newId(), accountId, propertyId, ...spec,
        })));
      }
      fields.push('specs');
      specsWritten = next.length;
    }
  }

  if (fields.length > 0) patch.updatedAt = new Date();
  if (Object.keys(patch).length > 0) {
    await tx.update(properties).set(patch).where(and(
      eq(properties.id, propertyId), eq(properties.accountId, accountId),
    ));
  }
  if (changes.length > 0) {
    await tx.insert(propertyChanges).values(changes.map((change) => ({
      id: newId(), accountId, propertyId, ...change,
    })));
  }

  const events: EmittedEvent[] = fields.length > 0 ? [{
    type: 'temari.property.updated.v1',
    accountId,
    subject: `property/${propertyId}`,
    data: { property_id: propertyId, ref_source: finalRefSource, ref_id: finalRefId, fields },
  }] : [];

  return {
    output: {
      property_id: propertyId,
      created: false,
      updated: fields.length > 0,
      operations_written: operationsWritten,
      charges_written: chargesWritten,
      specs_written: specsWritten,
    },
    events,
  };
}

/** A new property is a separate path: kind is fixed at creation and one ref may be born with it. */
export async function createProperty(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');
  if (input.property_id) throw new CommandError('invalid_input', 'property_id not allowed on create');

  await validateParentAndProject(tx, accountId, input);

  const propertyId = newId();
  const ref = input.ref_source !== undefined && input.ref_id !== undefined
    ? { source: input.ref_source, id: input.ref_id }
    : null;
  const observed = input.observed_at ? new Date(input.observed_at) : null;
  const lifecycleScope = (input.observed_scope ?? 'detail') === 'lifecycle';
  const location = input.location;
  await tx.insert(properties).values({
    id: propertyId, accountId, parentId: input.parent_id ?? null,
    projectId: input.project_id ?? null,
    kind: input.kind, use: input.use ?? null, subtype: input.subtype ?? null,
    name: input.name, description: input.description ?? null,
    media: input.media ?? [],
    active: input.active ?? false,
    latitude: location?.latitude ?? null, longitude: location?.longitude ?? null,
    state: location?.state ?? null, city: location?.city ?? null,
    neighborhood: location?.neighborhood ?? null,
    address: location?.address ?? null,
    // private by default: a street address an import shares by accident cannot be taken back
    addressIsPrivate: location?.address_private ?? true,
    deliveryStage: input.delivery?.stage ?? null,
    deliveryDate: input.delivery?.date ?? null,
    deliveryDatePrecision: input.delivery?.date_precision ?? (input.delivery?.date != null ? 'day' : null),
    deliveryFinish: input.delivery?.finish ?? null,
    metadata: cleanMetadata(input.metadata),
    tags: input.tags ?? [],
    refSource: ref?.source ?? null,
    refId: ref?.id ?? null,
    detailObservedAt: observed && !lifecycleScope ? observed : null,
    lifecycleObservedAt: observed && lifecycleScope ? observed : null,
  });

  if (input.financials?.operations?.length) {
    await tx.insert(propertyOperations).values(input.financials.operations.map((op) => ({
      id: newId(), accountId, propertyId, type: op.type,
      price: op.price !== undefined ? String(op.price) : null,
      priceOnRequest: op.price_on_request,
      currency: op.currency, priceBasis: op.price_basis,
      rentalPeriod: op.type === 'rental' ? op.rental_period ?? 'month' : null,
      includes: op.includes ?? [], financing: op.financing ?? [],
      terms: op.terms ?? null,
    })));
  }
  if (input.financials?.charges?.length) {
    const offered = new Set((input.financials.operations ?? []).map((op) => op.type));
    for (const charge of input.financials.charges) {
      if (charge.operation && !offered.has(charge.operation)) {
        throw new CommandError('invalid_input', 'charge_operation_missing');
      }
    }
    await tx.insert(propertyCharges).values(input.financials.charges.map((charge) => ({
      id: newId(), accountId, propertyId, kind: charge.kind,
      amount: String(charge.amount), currency: charge.currency,
      period: charge.period, operationType: charge.operation ?? null,
    })));
  }
  if (input.specs?.length) {
    await tx.insert(propertySpecs).values(input.specs.map((spec) => ({
      id: newId(), accountId, propertyId, scope: spec.scope, key: spec.key,
      valueText: typeof spec.value === 'string' ? spec.value : null,
      valueNumber: typeof spec.value === 'number' ? String(spec.value) : null,
      valueBoolean: typeof spec.value === 'boolean' ? spec.value : null,
      unit: spec.unit ?? null,
    })));
  }
  return {
    output: {
      property_id: propertyId, created: true, updated: false,
      operations_written: input.financials?.operations?.length ?? 0,
      charges_written: input.financials?.charges?.length ?? 0,
      specs_written: input.specs?.length ?? 0,
    },
    events: [{
      type: 'temari.property.ingested.v1',
      accountId,
      subject: `property/${propertyId}`,
      data: {
        property_id: propertyId,
        ref_source: ref?.source ?? null,
        ref_id: ref?.id ?? null,
      },
    }],
  };
}

/** The one inventory write entry point for neutral patches, direct or from an inbound record. */
export async function loadNeutralProperty(
  tx: Tx, input: UpsertInput, ctx: CommandContext,
): Promise<Result> {
  return upsertProperty(tx, input, ctx);
}

/**
 * Lateral subquery with a property's effective place names, computed once per row.
 * A property with any own name keeps its own three; one with none reads all three
 * from its nearest ancestor that has any (at most unit → building → development).
 */
export function effectivePlaceLateralSql(): SQL {
  // Drizzle renders columns unqualified inside sql``; qualify the outer row by hand
  // so the lateral subquery cannot bind to the aliased ancestor tables.
  return sql`(
    select src.state, src.city, src.neighborhood
    from (
      select 0 as depth, "properties".state, "properties".city, "properties".neighborhood
      union all
      select 1, place_parent.state, place_parent.city, place_parent.neighborhood
      from properties place_parent
      where place_parent.id = "properties".parent_id
        and place_parent.account_id = "properties".account_id
      union all
      select 2, place_grandparent.state, place_grandparent.city, place_grandparent.neighborhood
      from properties place_mid
      join properties place_grandparent
        on place_grandparent.id = place_mid.parent_id
       and place_grandparent.account_id = "properties".account_id
      where place_mid.id = "properties".parent_id
        and place_mid.account_id = "properties".account_id
    ) src
    where src.state is not null or src.city is not null or src.neighborhood is not null
    order by src.depth
    limit 1
  )`;
}

/** Read helpers for the query handlers. Group specs, delivery, location and places inherit from the parent at read time. */
export async function loadProperty(
  tx: Tx, accountId: string, propertyId: string, scope?: InventoryScope,
) {
  const [record] = await tx.select({
    ...getTableColumns(properties),
    effectiveState: sql<string | null>`place.state`,
    effectiveCity: sql<string | null>`place.city`,
    effectiveNeighborhood: sql<string | null>`place.neighborhood`,
  }).from(properties)
    .leftJoinLateral(sql`${effectivePlaceLateralSql()} as place`, sql`true`)
    .where(and(
      eq(properties.id, propertyId), eq(properties.accountId, accountId),
      inventoryScopeSql(scope),
    )).limit(1);
  if (!record) return null;
  const { effectiveState, effectiveCity, effectiveNeighborhood, ...row } = record;
  const hasOwnPlaces = row.state !== null || row.city !== null || row.neighborhood !== null;
  const places = {
    state: effectiveState,
    city: effectiveCity,
    neighborhood: effectiveNeighborhood,
    inherited: !hasOwnPlaces
      && (effectiveState !== null || effectiveCity !== null || effectiveNeighborhood !== null),
  };

  const parentColumns = {
    latitude: properties.latitude, longitude: properties.longitude,
    address: properties.address, addressIsPrivate: properties.addressIsPrivate,
    parentId: properties.parentId,
    deliveryStage: properties.deliveryStage, deliveryDate: properties.deliveryDate,
    deliveryDatePrecision: properties.deliveryDatePrecision,
    deliveryFinish: properties.deliveryFinish,
  };
  const [ops, charges, specs, parentRows] = await Promise.all([
    tx.select().from(propertyOperations)
      .where(and(eq(propertyOperations.propertyId, propertyId), eq(propertyOperations.accountId, accountId)))
      .orderBy(asc(propertyOperations.type), asc(propertyOperations.rentalPeriod)),
    // charges never inherit: a building's fee per unit differs by unit
    tx.select().from(propertyCharges)
      .where(and(eq(propertyCharges.propertyId, propertyId), eq(propertyCharges.accountId, accountId)))
      .orderBy(asc(propertyCharges.kind), asc(propertyCharges.operationType)),
    tx.select().from(propertySpecs).where(and(
      eq(propertySpecs.accountId, accountId),
      or(
        eq(propertySpecs.propertyId, propertyId),
        ...(row.parentId
          ? [and(
            eq(propertySpecs.propertyId, row.parentId),
            eq(propertySpecs.scope, 'group'),
          )]
          : []),
      ),
    )),
    row.parentId
      ? tx.select(parentColumns).from(properties).where(and(
        eq(properties.id, row.parentId), eq(properties.accountId, accountId),
      )).limit(1)
      : Promise.resolve([]),
  ]);
  const parent = parentRows[0];

  // a property with no coordinates and no address reads the nearest ancestor that has one
  const hasOwnLocation = row.latitude !== null || row.address !== null;
  let locationSource = hasOwnLocation || !parent ? row : parent;
  if (!hasOwnLocation && parent && parent.latitude === null && parent.address === null) {
    locationSource = row;
    let ancestorId: string | null = parent.parentId ?? null;
    while (ancestorId) {
      const [ancestor] = await tx.select(parentColumns).from(properties).where(and(
        eq(properties.id, ancestorId), eq(properties.accountId, accountId),
      )).limit(1);
      if (!ancestor) break;
      if (ancestor.latitude !== null || ancestor.address !== null) {
        locationSource = ancestor;
        break;
      }
      ancestorId = ancestor.parentId ?? null;
    }
  }

  return {
    row,
    operations: ops.map((op) => ({
      type: op.type, price: op.price !== null ? Number(op.price) : null,
      price_on_request: op.priceOnRequest,
      currency: op.currency,
      price_basis: op.priceBasis, rental_period: op.rentalPeriod,
      includes: op.includes, financing: op.financing, terms: op.terms,
    })),
    charges: charges.map((charge) => ({
      kind: charge.kind, amount: Number(charge.amount), currency: charge.currency,
      period: charge.period, operation: charge.operationType,
    })),
    specs: specs.map((spec) => ({
      scope: spec.scope, key: spec.key,
      value: spec.valueBoolean !== null ? spec.valueBoolean
        : spec.valueNumber !== null ? Number(spec.valueNumber)
        : spec.valueText as string,
      unit: spec.unit, inherited: spec.propertyId !== propertyId,
    })),
    location: {
      latitude: locationSource.latitude, longitude: locationSource.longitude,
      address: locationSource.address,
      address_private: locationSource.addressIsPrivate,
      inherited: locationSource !== row,
    },
    places,
    delivery: {
      stage: row.deliveryStage ?? parent?.deliveryStage ?? null,
      date: row.deliveryStage !== null ? row.deliveryDate : parent?.deliveryDate ?? null,
      date_precision: row.deliveryStage !== null
        ? row.deliveryDatePrecision
        : parent?.deliveryDatePrecision ?? null,
      finish: row.deliveryStage !== null ? row.deliveryFinish : parent?.deliveryFinish ?? null,
      inherited: row.deliveryStage === null && row.parentId !== null,
    },
  };
}

export function propertyFilters(accountId: string, filters: {
  kind?: string; active?: boolean; ref_source?: string;
  use?: string; subtype?: string; project_id?: string; tag?: string;
}, scope?: InventoryScope): SQL[] {
  const where: SQL[] = [eq(properties.accountId, accountId), inventoryScopeSql(scope)];
  if (filters.kind) where.push(eq(properties.kind, filters.kind));
  if (filters.active !== undefined) where.push(eq(properties.active, filters.active));
  if (filters.use) where.push(eq(properties.use, filters.use));
  if (filters.subtype) where.push(eq(properties.subtype, filters.subtype));
  if (filters.project_id) where.push(eq(properties.projectId, filters.project_id));
  if (filters.ref_source) where.push(eq(properties.refSource, filters.ref_source));
  if (filters.tag) where.push(sql`${properties.tags} @> array[${filters.tag}]::text[]`);
  return where;
}

export type PropertyChange = {
  property_id: string;
  field: 'price' | 'active' | 'delivery';
  operation: 'sale' | 'rental' | null;
  rental_period: 'month' | 'week' | 'night' | null;
  old_value: unknown;
  new_value: unknown;
  changed_at: Date;
};

/**
 * Every recorded change step of the given homes since `since`, oldest first, with no limit:
 * one row per step, so a price check sees each old amount. A unit also reads the delivery
 * steps of the parent it inherits delivery from.
 */
export async function loadPropertyChangeSteps(
  db: Db, accountId: string, propertyIds: string[], since: Date,
): Promise<PropertyChange[]> {
  if (propertyIds.length === 0) return [];
  return withAccount(db, accountId, async (tx) => {
    const homes = await tx.select({
      id: properties.id,
      parentId: properties.parentId,
      deliveryStage: properties.deliveryStage,
    }).from(properties).where(and(
      eq(properties.accountId, accountId), inArray(properties.id, propertyIds),
    ));
    const parentIds = homes.flatMap((home) => (home.parentId ? [home.parentId] : []));
    const rows = await tx.select().from(propertyChanges).where(and(
      eq(propertyChanges.accountId, accountId),
      gte(propertyChanges.createdAt, since),
      inArray(propertyChanges.propertyId, [...propertyIds, ...parentIds]),
    )).orderBy(asc(propertyChanges.createdAt), asc(propertyChanges.id));

    return rows.flatMap((row) => {
      const targets = [
        ...(homes.some((home) => home.id === row.propertyId) ? [row.propertyId] : []),
        ...(row.field === 'delivery'
          ? homes.filter((home) => home.parentId === row.propertyId && home.deliveryStage === null)
            .map((home) => home.id)
          : []),
      ];
      return targets.map((target) => ({
        property_id: target,
        field: row.field as PropertyChange['field'],
        operation: row.operation as PropertyChange['operation'],
        rental_period: row.rentalPeriod as PropertyChange['rental_period'],
        old_value: row.oldValue,
        new_value: row.newValue,
        changed_at: row.createdAt,
      }));
    });
  });
}

/**
 * Folds change steps (oldest first) per home, field and operation to the oldest old value and
 * the newest new value; a fold that went back to its start drops out. Newest first.
 */
export function foldPropertyChanges(steps: readonly PropertyChange[]): PropertyChange[] {
  const folds = new Map<string, PropertyChange[]>();
  for (const step of steps) {
    const key = [step.property_id, step.field, step.operation ?? '', step.rental_period ?? ''].join('|');
    folds.set(key, [...(folds.get(key) ?? []), step]);
  }
  return [...folds.values()].flatMap((list) => {
    const oldest = list[0]!;
    const newest = list.at(-1)!;
    if (canonicalHash(oldest.old_value) === canonicalHash(newest.new_value)) return [];
    return [{
      property_id: oldest.property_id,
      field: oldest.field,
      operation: oldest.operation,
      rental_period: oldest.rental_period,
      old_value: oldest.old_value,
      new_value: newest.new_value,
      changed_at: newest.changed_at,
    }];
  }).sort((a, b) => b.changed_at.getTime() - a.changed_at.getTime());
}

/**
 * Recorded changes of the given homes since `since`, newest first, at most 20. A change set
 * folds to the oldest old value and the newest new value per home, field and operation, and
 * a fold that went back to its start drops out. A unit also reads the delivery changes of
 * the parent it inherits delivery from.
 */
export async function loadPropertyChanges(
  db: Db, accountId: string, propertyIds: string[], since: Date,
): Promise<PropertyChange[]> {
  return foldPropertyChanges(await loadPropertyChangeSteps(db, accountId, propertyIds, since)).slice(0, 20);
}
