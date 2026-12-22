import { zoneDelete, zoneUpsert } from '@temari/contracts';
import type { ZoneMember } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { foldSql } from '../db/fold.ts';
import { accounts, zones } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata, mergeMetadata } from '../metadata.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';
import { canonicalHash } from '../serialization.ts';

type UpsertInput = z.infer<typeof zoneUpsert.input>;
type UpsertOutput = z.infer<typeof zoneUpsert.output>;
type Result = { output: UpsertOutput; events: EmittedEvent[] };

type Ref = { source: string; id: string };

function refOf(input: UpsertInput): Ref | null {
  return input.ref_source !== undefined && input.ref_id !== undefined
    ? { source: input.ref_source, id: input.ref_id }
    : null;
}

/** Serialize zone writes per account so two concurrent writes cannot both pass uniqueness. */
async function lockAccount(tx: Tx, accountId: string): Promise<void> {
  await tx.select({ id: accounts.id }).from(accounts)
    .where(eq(accounts.id, accountId)).for('update');
}

async function assertNameFree(
  tx: Tx,
  accountId: string,
  zoneId: string | null,
  name: string,
  aliases: readonly string[],
): Promise<void> {
  const candidates = JSON.stringify([name, ...aliases]);
  const [duplicate] = await tx.select({
    found: sql<boolean>`exists (
      select 1 from (
        select ${foldSql(sql`candidate.value`)} as folded
        from jsonb_array_elements_text(${candidates}::jsonb) as candidate(value)
      ) input_names
      group by input_names.folded
      having count(*) > 1
    )`,
  }).from(accounts).where(eq(accounts.id, accountId)).limit(1);
  if (duplicate?.found) throw new CommandError('invalid_input', 'zone_name_taken');

  const [taken] = await tx.select({
    found: sql<boolean>`exists (
      select 1 from zones z
      where z.account_id = ${accountId}
        ${zoneId ? sql`and z.id <> ${zoneId}::uuid` : sql``}
        and (
          ${foldSql(sql`z.name`)} in (
            select ${foldSql(sql`candidate.value`)}
            from jsonb_array_elements_text(${candidates}::jsonb) as candidate(value)
          )
          or exists (
            select 1 from unnest(z.aliases) as zone_alias(value)
            where ${foldSql(sql`zone_alias.value`)} in (
              select ${foldSql(sql`candidate.value`)}
              from jsonb_array_elements_text(${candidates}::jsonb) as candidate(value)
            )
          )
        )
    )`,
  }).from(accounts).where(eq(accounts.id, accountId)).limit(1);
  if (taken?.found) throw new CommandError('invalid_input', 'zone_name_taken');
}

export async function upsertZone(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');
  await lockAccount(tx, accountId);

  const ref = refOf(input);
  let zoneId = input.zone_id ?? null;
  let refOwnerId: string | null = null;
  if (ref) {
    const [owner] = await tx.select({ id: zones.id }).from(zones).where(and(
      eq(zones.accountId, accountId),
      eq(zones.refSource, ref.source),
      eq(zones.refId, ref.id),
    )).limit(1).for('update');
    refOwnerId = owner?.id ?? null;
    if (!zoneId && refOwnerId) zoneId = refOwnerId;
  }

  if (!zoneId) {
    if (!input.name) throw new CommandError('invalid_input', 'zone_name_required');
    if (!input.members) throw new CommandError('invalid_input', 'zone_members_required');
    const aliases = input.aliases ?? [];
    await assertNameFree(tx, accountId, null, input.name, aliases);
    const newZoneId = newId();
    await tx.insert(zones).values({
      id: newZoneId,
      accountId,
      name: input.name,
      aliases,
      members: input.members as ZoneMember[],
      metadata: cleanMetadata(input.metadata),
      refSource: ref?.source ?? null,
      refId: ref?.id ?? null,
    });
    return { output: { zone_id: newZoneId, created: true, updated: false }, events: [] };
  }

  const [existing] = await tx.select().from(zones).where(and(
    eq(zones.id, zoneId),
    eq(zones.accountId, accountId),
  )).limit(1).for('update');
  if (!existing) throw new CommandError('not_found', 'zone_not_found');
  if (ref && refOwnerId && refOwnerId !== zoneId) {
    throw new CommandError('invalid_input', 'zone_ref_mismatch');
  }

  const patch: Partial<typeof zones.$inferInsert> = {};
  const fields: string[] = [];
  const nextName = input.name ?? existing.name;
  const nextAliases = input.aliases ?? existing.aliases;
  const nextMembers = (input.members ?? existing.members) as ZoneMember[];
  await assertNameFree(tx, accountId, zoneId, nextName, nextAliases);

  if (existing.name !== nextName) {
    patch.name = nextName; fields.push('name');
  }
  if (input.aliases !== undefined && canonicalHash(existing.aliases) !== canonicalHash(nextAliases)) {
    patch.aliases = nextAliases; fields.push('aliases');
  }
  if (input.members !== undefined && canonicalHash(existing.members) !== canonicalHash(nextMembers)) {
    patch.members = nextMembers; fields.push('members');
  }
  if (ref) {
    if (existing.refSource !== null || existing.refId !== null) {
      if (existing.refSource !== ref.source || existing.refId !== ref.id) {
        throw new CommandError('invalid_input', 'zone_ref_mismatch');
      }
    } else {
      patch.refSource = ref.source;
      patch.refId = ref.id;
      fields.push('ref_source', 'ref_id');
    }
  }
  if (input.metadata !== undefined) {
    const stored = existing.metadata ?? {};
    const merged = mergeMetadata(stored, input.metadata);
    if (JSON.stringify(merged) !== JSON.stringify(stored)) {
      patch.metadata = merged;
      fields.push('metadata');
    }
  }
  if (fields.length > 0) {
    patch.updatedAt = new Date();
    await tx.update(zones).set(patch).where(and(
      eq(zones.id, zoneId),
      eq(zones.accountId, accountId),
    ));
  }
  return { output: { zone_id: zoneId, created: false, updated: fields.length > 0 }, events: [] };
}

export async function deleteZone(
  tx: Tx, input: z.infer<typeof zoneDelete.input>, ctx: CommandContext,
): Promise<{ output: z.infer<typeof zoneDelete.output>; events: EmittedEvent[] }> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');
  await lockAccount(tx, accountId);

  const ref = input.ref_source !== undefined && input.ref_id !== undefined
    ? { source: input.ref_source, id: input.ref_id }
    : null;
  let refOwnerId: string | null = null;
  if (ref) {
    const [owner] = await tx.select({ id: zones.id }).from(zones).where(and(
      eq(zones.accountId, accountId),
      eq(zones.refSource, ref.source),
      eq(zones.refId, ref.id),
    )).limit(1);
    refOwnerId = owner?.id ?? null;
  }
  const zoneId = input.zone_id ?? refOwnerId;
  if (!zoneId) throw new CommandError('not_found', 'zone_not_found');
  if (input.zone_id && refOwnerId && refOwnerId !== input.zone_id) {
    throw new CommandError('invalid_input', 'zone_ref_mismatch');
  }
  const deleted = await tx.delete(zones).where(and(
    eq(zones.id, zoneId),
    eq(zones.accountId, accountId),
  )).returning({ id: zones.id });
  if (deleted.length === 0) throw new CommandError('not_found', 'zone_not_found');
  return { output: { deleted: true as const }, events: [] };
}
