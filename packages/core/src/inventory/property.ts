import {
  parentKindAllowed, projectMemberAllowed, propertyMerge, propertyUpsert,
  type PropertyKind,
} from '@temari/contracts';
import { and, asc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import {
  projects, properties, propertyCharges, propertyExternalRefs, propertyOperations, propertySpecs,
} from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { canonicalHash } from '../serialization.ts';

type UpsertInput = z.infer<typeof propertyUpsert.input>;
type MergeInput = z.infer<typeof propertyMerge.input>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
 * merge, child moves and side effects stay inside this module.
 */
export async function upsertProperty(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');

  let propertyId = input.property_id ?? null;
  let existingRef: typeof propertyExternalRefs.$inferSelect | undefined;
  const lifecycleScope = input.external?.metadata?.scope === 'lifecycle';
  const observed = input.external?.observed_at ? new Date(input.external.observed_at) : null;

  if (input.external) {
    // Lock the ref so a merge or a concurrent writer cannot move it under this write.
    const [ref] = await tx.select().from(propertyExternalRefs).where(and(
      eq(propertyExternalRefs.accountId, accountId),
      eq(propertyExternalRefs.source, input.external.source),
      eq(propertyExternalRefs.externalId, input.external.external_id),
    )).limit(1).for('update');
    existingRef = ref;
    if (ref) {
      if (input.property_id && input.property_id !== ref.propertyId) {
        throw new CommandError('invalid_input', 'property_ref_mismatch');
      }
      propertyId = ref.propertyId;
    }
  }
  if (!propertyId) throw new CommandError('invalid_input', 'property_id or external is required');

  // Locked before every read below: two concurrent writes must serialize so a
  // tied charge cannot survive the removal of its operation (docs rule).
  const [existing] = await tx.select().from(properties).where(and(
    eq(properties.id, propertyId),
    eq(properties.accountId, accountId),
  )).limit(1).for('update');
  if (!existing) throw new CommandError('not_found', 'property_not_found');

  const clocks = isRecord(existing.metadata) ? existing.metadata : {};
  const lifecycleAt = clocks.lifecycle_observed_at;
  const detailAt = clocks.detail_observed_at;
  const stale = lifecycleScope
    ? typeof lifecycleAt === 'string' && Boolean(observed && observed < new Date(lifecycleAt))
    : typeof detailAt === 'string'
      ? Boolean(observed && observed < new Date(detailAt))
      : !lifecycleAt && Boolean(observed && existingRef?.observedAt && observed < existingRef.observedAt);
  if (stale || (!lifecycleScope && observed && existing.lastSourceUpdateAt
    && observed < existing.lastSourceUpdateAt)) {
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
  const patch: Partial<typeof properties.$inferInsert> = {};
  if (existing.kind !== input.kind) throw new CommandError('invalid_input', 'kind_is_immutable');
  if (!lifecycleScope && existing.name !== input.name) {
    patch.name = input.name; fields.push('name');
  }
  const activeStale = input.active !== undefined && typeof lifecycleAt === 'string'
    && Boolean(observed && observed < new Date(lifecycleAt));
  if (input.active !== undefined && !activeStale && existing.active !== input.active) {
    patch.active = input.active; fields.push('active');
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
      }
    }
  }
  if (!lifecycleScope && observed && (!existing.lastSourceUpdateAt || observed > existing.lastSourceUpdateAt)) {
    patch.lastSourceUpdateAt = observed;
  }
  if (observed) {
    patch.metadata = {
      ...clocks,
      [lifecycleScope ? 'lifecycle_observed_at' : 'detail_observed_at']: observed.toISOString(),
    };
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

  if (input.external) {
    if (existingRef) {
      await tx.update(propertyExternalRefs).set({
        observedAt: observed ?? existingRef.observedAt,
        payloadHash: input.external.payload_hash ?? existingRef.payloadHash,
        metadata: input.external.metadata ?? existingRef.metadata,
        updatedAt: new Date(),
      }).where(eq(propertyExternalRefs.id, existingRef.id));
    } else {
      await tx.insert(propertyExternalRefs).values({
        id: newId(), accountId, propertyId, source: input.external.source,
        externalId: input.external.external_id, observedAt: observed,
        payloadHash: input.external.payload_hash ?? null,
        metadata: input.external.metadata ?? {},
      });
    }
  }

  const events: EmittedEvent[] = fields.length > 0 ? [{
    type: 'temari.property.updated.v1',
    accountId,
    subject: `property/${propertyId}`,
    data: { property_id: propertyId, fields },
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

export async function findExternalRefPropertyId(
  tx: Tx, accountId: string, source: string, externalId: string,
): Promise<string | null> {
  const [ref] = await tx.select({ propertyId: propertyExternalRefs.propertyId })
    .from(propertyExternalRefs).where(and(
      eq(propertyExternalRefs.accountId, accountId),
      eq(propertyExternalRefs.source, source),
      eq(propertyExternalRefs.externalId, externalId),
    )).limit(1);
  return ref?.propertyId ?? null;
}

/** A new property is a separate path: kind is fixed at creation and one ref may be born with it. */
export async function createProperty(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');
  if (input.property_id) throw new CommandError('invalid_input', 'property_id not allowed on create');
  if (!input.external) throw new CommandError('invalid_input', 'external is required on create');

  await validateParentAndProject(tx, accountId, input);

  const propertyId = newId();
  const observed = input.external.observed_at ? new Date(input.external.observed_at) : null;
  const lifecycleScope = input.external.metadata?.scope === 'lifecycle';
  const clocks = observed
    ? { [lifecycleScope ? 'lifecycle_observed_at' : 'detail_observed_at']: observed.toISOString() }
    : {};
  const location = input.location;
  await tx.insert(properties).values({
    id: propertyId, accountId, parentId: input.parent_id ?? null,
    projectId: input.project_id ?? null,
    kind: input.kind, use: input.use ?? null, subtype: input.subtype ?? null,
    name: input.name, description: input.description ?? null,
    active: input.active ?? false,
    latitude: location?.latitude ?? null, longitude: location?.longitude ?? null,
    address: location?.address ?? null,
    // private by default: a street address an import shares by accident cannot be taken back
    addressIsPrivate: location?.address_private ?? true,
    deliveryStage: input.delivery?.stage ?? null,
    deliveryDate: input.delivery?.date ?? null,
    deliveryDatePrecision: input.delivery?.date_precision ?? (input.delivery?.date != null ? 'day' : null),
    deliveryFinish: input.delivery?.finish ?? null,
    metadata: clocks, lastSourceUpdateAt: lifecycleScope ? null : observed,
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
  await tx.insert(propertyExternalRefs).values({
    id: newId(), accountId, propertyId, source: input.external.source,
    externalId: input.external.external_id, observedAt: observed,
    payloadHash: input.external.payload_hash ?? null,
    metadata: input.external.metadata ?? {},
  });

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
        property_id: propertyId, source: input.external.source,
        external_id: input.external.external_id,
      },
    }],
  };
}

/** The one inventory write entry point for neutral patches, direct or from an inbound record. */
export async function loadNeutralProperty(
  tx: Tx, input: UpsertInput, ctx: CommandContext,
): Promise<Result> {
  const known = input.property_id ?? (input.external
    ? await findExternalRefPropertyId(
      tx, ctx.accountId!, input.external.source, input.external.external_id,
    )
    : null);
  return known ? upsertProperty(tx, input, ctx) : createProperty(tx, input, ctx);
}

/** Merge is user-initiated identity resolution: refs move, children dedupe by key, newest wins. */
export async function mergeProperties(
  tx: Tx, input: MergeInput, ctx: CommandContext,
): Promise<{ output: z.infer<typeof propertyMerge.output>; events: EmittedEvent[] }> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');
  const targetId = input.property_id;
  const sourceId = input.source_property_id;

  const rows = await tx.select({ id: properties.id }).from(properties).where(and(
    eq(properties.accountId, accountId),
    sql`${properties.id} in (${targetId}::uuid, ${sourceId}::uuid)`,
  ));
  if (rows.length !== 2) throw new CommandError('not_found', 'property_not_found');

  const [child] = await tx.select({ id: properties.id }).from(properties).where(and(
    eq(properties.accountId, accountId),
    eq(properties.parentId, sourceId),
  )).limit(1);
  if (child) throw new CommandError('invalid_input', 'property_has_children');

  // The charge limit is checked before anything moves: two valid properties can
  // otherwise merge into a target the panel can no longer edit (max 10 charges;
  // operations need no check — only 4 distinct keys exist). The union counts
  // distinct keys: a source row conflicting with a target row collapses into it.
  const targetChargeKeys = (await tx.select({
    kind: propertyCharges.kind, operationType: propertyCharges.operationType,
  }).from(propertyCharges).where(and(
    eq(propertyCharges.accountId, accountId), eq(propertyCharges.propertyId, targetId),
  ))).map((charge) => `${charge.kind}/${charge.operationType ?? ''}`);
  const sourceCharges = await tx.select().from(propertyCharges)
    .where(and(eq(propertyCharges.accountId, accountId), eq(propertyCharges.propertyId, sourceId)));
  const chargeKeys = new Set([
    ...targetChargeKeys,
    ...sourceCharges.map((charge) => `${charge.kind}/${charge.operationType ?? ''}`),
  ]);
  if (chargeKeys.size > 10) {
    throw new CommandError('invalid_input', 'property_charges_limit');
  }
  const sourceOps = await tx.select().from(propertyOperations)
    .where(and(eq(propertyOperations.accountId, accountId), eq(propertyOperations.propertyId, sourceId)));

  const sourceRefs = await tx.select().from(propertyExternalRefs)
    .where(and(eq(propertyExternalRefs.accountId, accountId), eq(propertyExternalRefs.propertyId, sourceId)));
  let movedRefs = 0;
  for (const ref of sourceRefs) {
    const [conflict] = await tx.select({ id: propertyExternalRefs.id }).from(propertyExternalRefs).where(and(
      eq(propertyExternalRefs.accountId, accountId),
      eq(propertyExternalRefs.propertyId, targetId),
      eq(propertyExternalRefs.source, ref.source),
      eq(propertyExternalRefs.externalId, ref.externalId),
    )).limit(1);
    if (conflict) {
      await tx.delete(propertyExternalRefs).where(eq(propertyExternalRefs.id, ref.id));
    } else {
      await tx.update(propertyExternalRefs).set({ propertyId: targetId, updatedAt: new Date() })
        .where(eq(propertyExternalRefs.id, ref.id));
      movedRefs += 1;
    }
  }

  for (const op of sourceOps) {
    // one operation per type and rental period; the period decides which row conflicts
    const conflictFilter = op.rentalPeriod === null
      ? and(
        eq(propertyOperations.accountId, accountId),
        eq(propertyOperations.propertyId, targetId),
        eq(propertyOperations.type, op.type),
        sql`${propertyOperations.rentalPeriod} is null`,
      )
      : and(
        eq(propertyOperations.accountId, accountId),
        eq(propertyOperations.propertyId, targetId),
        eq(propertyOperations.type, op.type),
        eq(propertyOperations.rentalPeriod, op.rentalPeriod),
      );
    const [conflict] = await tx.select().from(propertyOperations).where(conflictFilter).limit(1);
    // Moving or copying keeps the row's edit timestamp: "newest child wins" ranks
    // by value edit, never by the moment a merge happened to move the row.
    if (!conflict) {
      await tx.update(propertyOperations).set({ propertyId: targetId })
        .where(eq(propertyOperations.id, op.id));
    } else if (op.updatedAt > conflict.updatedAt) {
      await tx.update(propertyOperations).set({
        price: op.price, priceOnRequest: op.priceOnRequest, currency: op.currency, priceBasis: op.priceBasis,
        includes: op.includes, financing: op.financing, terms: op.terms, updatedAt: op.updatedAt,
      }).where(eq(propertyOperations.id, conflict.id));
      await tx.delete(propertyOperations).where(eq(propertyOperations.id, op.id));
    } else {
      await tx.delete(propertyOperations).where(eq(propertyOperations.id, op.id));
    }
  }

  for (const charge of sourceCharges) {
    // one charge per kind and tied operation; an untied charge conflicts only with an untied one
    const conflictFilter = charge.operationType === null
      ? and(
        eq(propertyCharges.accountId, accountId),
        eq(propertyCharges.propertyId, targetId),
        eq(propertyCharges.kind, charge.kind),
        sql`${propertyCharges.operationType} is null`,
      )
      : and(
        eq(propertyCharges.accountId, accountId),
        eq(propertyCharges.propertyId, targetId),
        eq(propertyCharges.kind, charge.kind),
        eq(propertyCharges.operationType, charge.operationType),
      );
    const [conflict] = await tx.select().from(propertyCharges).where(conflictFilter).limit(1);
    if (!conflict) {
      await tx.update(propertyCharges).set({ propertyId: targetId })
        .where(eq(propertyCharges.id, charge.id));
    } else if (charge.updatedAt > conflict.updatedAt) {
      await tx.update(propertyCharges).set({
        amount: charge.amount, currency: charge.currency, period: charge.period,
        updatedAt: charge.updatedAt,
      }).where(eq(propertyCharges.id, conflict.id));
      await tx.delete(propertyCharges).where(eq(propertyCharges.id, charge.id));
    } else {
      await tx.delete(propertyCharges).where(eq(propertyCharges.id, charge.id));
    }
  }

  // After moving operations and charges, the merge target must still satisfy the
  // tied-charge rule; throwing here rolls the whole merge back.
  const [types, tied] = await Promise.all([
    tx.selectDistinct({ type: propertyOperations.type }).from(propertyOperations).where(and(
      eq(propertyOperations.propertyId, targetId), eq(propertyOperations.accountId, accountId),
    )),
    tx.select({ operationType: propertyCharges.operationType }).from(propertyCharges).where(and(
      eq(propertyCharges.propertyId, targetId), eq(propertyCharges.accountId, accountId),
    )),
  ]);
  const offered = new Set(types.map((row) => row.type));
  for (const charge of tied) {
    if (charge.operationType && !offered.has(charge.operationType)) {
      throw new CommandError('invalid_input', 'charge_operation_missing');
    }
  }

  const sourceSpecs = await tx.select().from(propertySpecs)
    .where(and(eq(propertySpecs.accountId, accountId), eq(propertySpecs.propertyId, sourceId)));
  for (const spec of sourceSpecs) {
    const [conflict] = await tx.select().from(propertySpecs).where(and(
      eq(propertySpecs.accountId, accountId),
      eq(propertySpecs.propertyId, targetId),
      eq(propertySpecs.scope, spec.scope),
      eq(propertySpecs.key, spec.key),
    )).limit(1);
    if (!conflict) {
      await tx.update(propertySpecs).set({ propertyId: targetId, updatedAt: new Date() })
        .where(eq(propertySpecs.id, spec.id));
    } else if (spec.updatedAt > conflict.updatedAt) {
      await tx.update(propertySpecs).set({
        valueText: spec.valueText, valueNumber: spec.valueNumber,
        valueBoolean: spec.valueBoolean, unit: spec.unit, updatedAt: new Date(),
      }).where(eq(propertySpecs.id, conflict.id));
      await tx.delete(propertySpecs).where(eq(propertySpecs.id, spec.id));
    } else {
      await tx.delete(propertySpecs).where(eq(propertySpecs.id, spec.id));
    }
  }

  await tx.update(properties).set({ active: false, updatedAt: new Date(), parentId: null })
    .where(eq(properties.id, sourceId));
  await tx.update(properties).set({ updatedAt: new Date() }).where(eq(properties.id, targetId));

  return {
    output: { property_id: targetId, archived_property_id: sourceId, moved_refs: movedRefs },
    events: [{
      type: 'temari.property.merged.v1',
      accountId,
      subject: `property/${targetId}`,
      data: { property_id: targetId, merged_property_id: sourceId },
    }],
  };
}

/** Read helpers for the query handlers. Group specs, delivery and location inherit from the parent at read time. */
export async function loadProperty(tx: Tx, accountId: string, propertyId: string) {
  const [row] = await tx.select().from(properties).where(and(
    eq(properties.id, propertyId), eq(properties.accountId, accountId),
  )).limit(1);
  if (!row) return null;

  const parentColumns = {
    latitude: properties.latitude, longitude: properties.longitude,
    address: properties.address, addressIsPrivate: properties.addressIsPrivate,
    parentId: properties.parentId,
    deliveryStage: properties.deliveryStage, deliveryDate: properties.deliveryDate,
    deliveryDatePrecision: properties.deliveryDatePrecision,
    deliveryFinish: properties.deliveryFinish,
  };
  const [ops, charges, specs, refs, parentRows] = await Promise.all([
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
    tx.select().from(propertyExternalRefs)
      .where(and(eq(propertyExternalRefs.propertyId, propertyId), eq(propertyExternalRefs.accountId, accountId))),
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
    external_refs: refs.map((ref) => ({
      source: ref.source, external_id: ref.externalId,
      observed_at: ref.observedAt ? ref.observedAt.toISOString() : null,
      metadata: ref.metadata,
    })),
    location: {
      latitude: locationSource.latitude, longitude: locationSource.longitude,
      address: locationSource.address,
      address_private: locationSource.addressIsPrivate,
      inherited: locationSource !== row,
    },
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
  kind?: string; active?: boolean; source?: string;
  use?: string; subtype?: string; project_id?: string;
}): SQL[] {
  const where: SQL[] = [eq(properties.accountId, accountId)];
  if (filters.kind) where.push(eq(properties.kind, filters.kind));
  if (filters.active !== undefined) where.push(eq(properties.active, filters.active));
  if (filters.use) where.push(eq(properties.use, filters.use));
  if (filters.subtype) where.push(eq(properties.subtype, filters.subtype));
  if (filters.project_id) where.push(eq(properties.projectId, filters.project_id));
  if (filters.source) where.push(sql`exists (
    select 1 from "property_external_refs" r
    where r.account_id = ${accountId} and r.property_id = "properties"."id" and r.source = ${filters.source}
  )`);
  return where;
}
