import { propertyMerge, propertyUpsert } from '@temari/contracts';
import { and, asc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import {
  properties, propertyExternalRefs, propertyOperations, propertySpecs,
} from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { canonicalHash } from '../serialization.ts';

type UpsertInput = z.infer<typeof propertyUpsert.input>;
type MergeInput = z.infer<typeof propertyMerge.input>;

type Result = {
  output: z.infer<typeof propertyUpsert.output>;
  events: EmittedEvent[];
};

/**
 * The only writer of inventory state. Callers send a neutral patch; dedupe,
 * merge, child replacement and side effects stay inside this module.
 */
export async function upsertProperty(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');

  let propertyId = input.property_id ?? null;
  let existingRef: typeof propertyExternalRefs.$inferSelect | undefined;
  const lifecycleScope = input.external?.metadata?.scope === 'lifecycle';

  if (input.external) {
    const [ref] = await tx.select().from(propertyExternalRefs).where(and(
      eq(propertyExternalRefs.accountId, accountId),
      eq(propertyExternalRefs.source, input.external.source),
      eq(propertyExternalRefs.externalId, input.external.external_id),
    )).limit(1);
    existingRef = ref;
    if (ref) {
      if (input.property_id && input.property_id !== ref.propertyId) {
        throw new CommandError('invalid_input', 'property_ref_mismatch');
      }
      propertyId = ref.propertyId;
      const observed = input.external.observed_at ? new Date(input.external.observed_at) : null;
      const lifecycleAt = ref.metadata?.lifecycle_observed_at;
      const detailAt = ref.metadata?.detail_observed_at;
      // Lifecycle and detail have separate clocks; neither can reject the other's stream.
      const earlier = lifecycleScope
        ? typeof lifecycleAt === 'string' && Boolean(observed && observed < new Date(lifecycleAt))
        : typeof detailAt === 'string'
          ? Boolean(observed && observed < new Date(detailAt))
          : !lifecycleAt && Boolean(observed && ref.observedAt && observed < ref.observedAt);
      if (earlier) {
        return {
          output: {
            property_id: propertyId, created: false, updated: false,
            operations_written: 0, specs_written: 0,
          },
          events: [],
        };
      }
    }
  }
  if (!propertyId) throw new CommandError('invalid_input', 'property_id or external is required');

  const [existing] = await tx.select().from(properties).where(and(
    eq(properties.id, propertyId),
    eq(properties.accountId, accountId),
  )).limit(1);
  if (!existing) throw new CommandError('not_found', 'property_not_found');

  const observedAfterRef = input.external?.observed_at
    ? new Date(input.external.observed_at) : null;
  if (!lifecycleScope && observedAfterRef && existing.lastSourceUpdateAt
    && observedAfterRef < existing.lastSourceUpdateAt) {
    return {
      output: {
        property_id: propertyId, created: false, updated: false,
        operations_written: 0, specs_written: 0,
      },
      events: [],
    };
  }

  if (input.parent_id) {
    const [parent] = await tx.select({ kind: properties.kind }).from(properties).where(and(
      eq(properties.id, input.parent_id),
      eq(properties.accountId, accountId),
    )).limit(1);
    if (!parent || parent.kind !== 'building' || input.kind !== 'unit') {
      throw new CommandError('invalid_input', 'invalid_parent');
    }
  }

  const fields: string[] = [];
  const patch: Partial<typeof properties.$inferInsert> = {};
  if (existing.kind !== input.kind) throw new CommandError('invalid_input', 'kind_is_immutable');
  if (!lifecycleScope && existing.name !== input.name) {
    patch.name = input.name; fields.push('name');
  }
  if (input.status !== undefined && existing.status !== input.status) {
    patch.status = input.status; fields.push('status');
  }
  if (!lifecycleScope) {
    if (Object.hasOwn(input, 'subtype') && existing.subtype !== input.subtype) {
      patch.subtype = input.subtype ?? null; fields.push('subtype');
    }
    if (Object.hasOwn(input, 'latitude') && existing.latitude !== input.latitude) {
      patch.latitude = input.latitude ?? null; fields.push('latitude');
    }
    if (Object.hasOwn(input, 'longitude') && existing.longitude !== input.longitude) {
      patch.longitude = input.longitude ?? null; fields.push('longitude');
    }
    if (input.location_labels
      && canonicalHash(existing.locationLabels) !== canonicalHash(input.location_labels)) {
      patch.locationLabels = input.location_labels; fields.push('location_labels');
    }
  }
  const observed = input.external?.observed_at ? new Date(input.external.observed_at) : null;
  if (!lifecycleScope && observed && (!existing.lastSourceUpdateAt || observed > existing.lastSourceUpdateAt)) {
    patch.lastSourceUpdateAt = observed;
  }

  let operationsWritten = 0;
  if (!lifecycleScope && input.operations) {
    const next = input.operations.map((op) => ({
      type: op.type, price: String(op.price), currency: op.currency, terms: op.terms ?? null,
    })).sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    const current = (await tx.select({
      type: propertyOperations.type, price: propertyOperations.price,
      currency: propertyOperations.currency, terms: propertyOperations.terms,
    }).from(propertyOperations).where(and(
      eq(propertyOperations.propertyId, propertyId), eq(propertyOperations.accountId, accountId),
    )).orderBy(asc(propertyOperations.type), asc(propertyOperations.price)))
      .map((row) => ({
        type: row.type, price: String(Number(row.price)), currency: row.currency, terms: row.terms,
      }));
    if (canonicalHash(current) !== canonicalHash(next)) {
      await tx.delete(propertyOperations).where(and(
        eq(propertyOperations.propertyId, propertyId), eq(propertyOperations.accountId, accountId),
      ));
      if (next.length > 0) {
        await tx.insert(propertyOperations).values(next.map((op) => ({
          id: newId(), accountId, propertyId, ...op,
        })));
      }
      fields.push('operations');
      operationsWritten = next.length;
    }
  }

  let specsWritten = 0;
  if (!lifecycleScope && input.specs) {
    const next = input.specs.map((spec) => ({
      scope: spec.scope, key: spec.key, valueText: spec.value_text ?? null,
      valueNumber: spec.value_number === undefined ? null : String(spec.value_number),
      unit: spec.unit ?? null,
    })).sort((a, b) => canonicalHash(a).localeCompare(canonicalHash(b)));
    const current = (await tx.select({
      scope: propertySpecs.scope, key: propertySpecs.key,
      valueText: propertySpecs.valueText, valueNumber: propertySpecs.valueNumber,
      unit: propertySpecs.unit,
    }).from(propertySpecs).where(and(
      eq(propertySpecs.propertyId, propertyId), eq(propertySpecs.accountId, accountId),
    )).orderBy(asc(propertySpecs.scope), asc(propertySpecs.key)))
      .map((row) => ({
        scope: row.scope, key: row.key, valueText: row.valueText,
        valueNumber: row.valueNumber === null ? null : String(Number(row.valueNumber)),
        unit: row.unit,
      }));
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
        metadata: lifecycleScope
          ? {
            ...existingRef.metadata,
            ...input.external.metadata,
            ...(observed ? { lifecycle_observed_at: observed.toISOString() } : {}),
          }
          : {
            ...existingRef.metadata,
            ...input.external.metadata,
            ...(observed ? { detail_observed_at: observed.toISOString() } : {}),
          },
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

  if (input.parent_id) {
    const [parent] = await tx.select({ kind: properties.kind }).from(properties).where(and(
      eq(properties.id, input.parent_id), eq(properties.accountId, accountId),
    )).limit(1);
    if (!parent || parent.kind !== 'building' || input.kind !== 'unit') {
      throw new CommandError('invalid_input', 'invalid_parent');
    }
  }

  const propertyId = newId();
  const observed = input.external.observed_at ? new Date(input.external.observed_at) : null;
  const lifecycleScope = input.external.metadata?.scope === 'lifecycle';
  const refMetadata = observed
    ? {
      ...input.external.metadata,
      [lifecycleScope ? 'lifecycle_observed_at' : 'detail_observed_at']: observed.toISOString(),
    }
    : input.external.metadata ?? {};
  await tx.insert(properties).values({
    id: propertyId, accountId, parentId: input.parent_id ?? null,
    kind: input.kind, subtype: input.subtype ?? null, name: input.name,
    status: input.status ?? 'draft', latitude: input.latitude ?? null,
    longitude: input.longitude ?? null, locationLabels: input.location_labels ?? {},
    metadata: {}, lastSourceUpdateAt: lifecycleScope ? null : observed,
  });

  if (input.operations?.length) {
    await tx.insert(propertyOperations).values(input.operations.map((op) => ({
      id: newId(), accountId, propertyId, type: op.type, price: String(op.price),
      currency: op.currency, terms: op.terms ?? null,
    })));
  }
  if (input.specs?.length) {
    await tx.insert(propertySpecs).values(input.specs.map((spec) => ({
      id: newId(), accountId, propertyId, scope: spec.scope, key: spec.key,
      valueText: spec.value_text ?? null,
      valueNumber: spec.value_number === undefined ? null : String(spec.value_number),
      unit: spec.unit ?? null,
    })));
  }
  await tx.insert(propertyExternalRefs).values({
    id: newId(), accountId, propertyId, source: input.external.source,
    externalId: input.external.external_id, observedAt: observed,
    payloadHash: input.external.payload_hash ?? null,
    metadata: refMetadata,
  });

  return {
    output: {
      property_id: propertyId, created: true, updated: false,
      operations_written: input.operations?.length ?? 0,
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

  const sourceOps = await tx.select().from(propertyOperations)
    .where(and(eq(propertyOperations.accountId, accountId), eq(propertyOperations.propertyId, sourceId)));
  for (const op of sourceOps) {
    const [conflict] = await tx.select().from(propertyOperations).where(and(
      eq(propertyOperations.accountId, accountId),
      eq(propertyOperations.propertyId, targetId),
      eq(propertyOperations.type, op.type),
    )).limit(1);
    if (!conflict) {
      await tx.update(propertyOperations).set({ propertyId: targetId, updatedAt: new Date() })
        .where(eq(propertyOperations.id, op.id));
    } else if (op.updatedAt > conflict.updatedAt) {
      await tx.update(propertyOperations).set({
        price: op.price, currency: op.currency, terms: op.terms, updatedAt: new Date(),
      }).where(eq(propertyOperations.id, conflict.id));
      await tx.delete(propertyOperations).where(eq(propertyOperations.id, op.id));
    } else {
      await tx.delete(propertyOperations).where(eq(propertyOperations.id, op.id));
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
        unit: spec.unit, updatedAt: new Date(),
      }).where(eq(propertySpecs.id, conflict.id));
      await tx.delete(propertySpecs).where(eq(propertySpecs.id, spec.id));
    } else {
      await tx.delete(propertySpecs).where(eq(propertySpecs.id, spec.id));
    }
  }

  await tx.update(properties).set({ status: 'closed', updatedAt: new Date(), parentId: null })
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

/** Read helpers for the query handlers. Group specs are inherited at read time. */
export async function loadProperty(tx: Tx, accountId: string, propertyId: string) {
  const [row] = await tx.select().from(properties).where(and(
    eq(properties.id, propertyId), eq(properties.accountId, accountId),
  )).limit(1);
  if (!row) return null;

  const [ops, specs, refs] = await Promise.all([
    tx.select().from(propertyOperations)
      .where(and(eq(propertyOperations.propertyId, propertyId), eq(propertyOperations.accountId, accountId))),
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
  ]);

  return {
    row,
    operations: ops.map((op) => ({
      type: op.type, price: Number(op.price), currency: op.currency, terms: op.terms,
    })),
    specs: specs.map((spec) => ({
      scope: spec.scope, key: spec.key, value_text: spec.valueText,
      value_number: spec.valueNumber === null ? null : Number(spec.valueNumber),
      unit: spec.unit, inherited: spec.propertyId !== propertyId,
    })),
    external_refs: refs.map((ref) => ({
      source: ref.source, external_id: ref.externalId,
      observed_at: ref.observedAt ? ref.observedAt.toISOString() : null,
      metadata: ref.metadata,
    })),
  };
}

export function propertyFilters(accountId: string, filters: {
  kind?: string; status?: string; source?: string;
}): SQL[] {
  const where: SQL[] = [eq(properties.accountId, accountId)];
  if (filters.kind) where.push(eq(properties.kind, filters.kind));
  if (filters.status) where.push(eq(properties.status, filters.status));
  if (filters.source) where.push(sql`exists (
    select 1 from "property_external_refs" r
    where r.account_id = ${accountId} and r.property_id = "properties"."id" and r.source = ${filters.source}
  )`);
  return where;
}
