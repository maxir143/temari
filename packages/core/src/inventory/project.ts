import { projectUpsert } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { projects } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata, mergeMetadata } from '../metadata.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';

type UpsertInput = z.infer<typeof projectUpsert.input>;
type Result = {
  output: z.infer<typeof projectUpsert.output>;
  events: EmittedEvent[];
};

type Ref = { source: string; id: string };

function refOf(input: UpsertInput): Ref | null {
  return input.ref_source !== undefined && input.ref_id !== undefined
    ? { source: input.ref_source, id: input.ref_id }
    : null;
}

async function createProject(
  tx: Tx,
  input: UpsertInput,
  accountId: string,
  ref: Ref | null,
): Promise<Result> {
  const projectId = newId();
  await tx.insert(projects).values({
    id: projectId,
    accountId,
    name: input.name,
    description: input.description ?? null,
    developerName: input.developer_name ?? null,
    metadata: cleanMetadata(input.metadata),
    refSource: ref?.source ?? null,
    refId: ref?.id ?? null,
  });
  return {
    output: { project_id: projectId, created: true, updated: false },
    events: [{
      type: 'temari.project.created.v1',
      accountId,
      subject: `project/${projectId}`,
      data: {
        project_id: projectId,
        ref_source: ref?.source ?? null,
        ref_id: ref?.id ?? null,
      },
    }],
  };
}

/** The only writer of project state. No id = create; with id = account-scoped patch. */
export async function upsertProject(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');

  const ref = refOf(input);
  let projectId = input.project_id ?? null;
  let refOwnerId: string | null = null;
  if (ref) {
    // Lock the ref owner so a concurrent writer cannot attach the same ref elsewhere.
    const [owner] = await tx.select({ id: projects.id }).from(projects).where(and(
      eq(projects.accountId, accountId),
      eq(projects.refSource, ref.source),
      eq(projects.refId, ref.id),
    )).limit(1).for('update');
    refOwnerId = owner?.id ?? null;
    if (!projectId && refOwnerId) projectId = refOwnerId;
  }
  if (!projectId) return createProject(tx, input, accountId, ref);

  const [existing] = await tx.select().from(projects).where(and(
    eq(projects.id, projectId),
    eq(projects.accountId, accountId),
  )).limit(1).for('update');
  if (!existing) throw new CommandError('not_found', 'project_not_found');

  const patch: Partial<typeof projects.$inferInsert> = {};
  const fields: string[] = [];
  if (existing.name !== input.name) {
    patch.name = input.name; fields.push('name');
  }
  if (Object.hasOwn(input, 'description') && existing.description !== (input.description ?? null)) {
    patch.description = input.description ?? null; fields.push('description');
  }
  if (Object.hasOwn(input, 'developer_name') && existing.developerName !== (input.developer_name ?? null)) {
    patch.developerName = input.developer_name ?? null; fields.push('developer_name');
  }
  let finalRefSource = existing.refSource;
  let finalRefId = existing.refId;
  if (ref) {
    if (refOwnerId && refOwnerId !== projectId) {
      throw new CommandError('invalid_input', 'project_ref_mismatch');
    }
    if (existing.refSource !== null || existing.refId !== null) {
      if (existing.refSource !== ref.source || existing.refId !== ref.id) {
        throw new CommandError('invalid_input', 'project_ref_mismatch');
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
  if (fields.length > 0) {
    patch.updatedAt = new Date();
    await tx.update(projects).set(patch).where(and(
      eq(projects.id, projectId),
      eq(projects.accountId, accountId),
    ));
  }

  return {
    output: { project_id: projectId, created: false, updated: fields.length > 0 },
    events: fields.length > 0 ? [{
      type: 'temari.project.updated.v1',
      accountId,
      subject: `project/${projectId}`,
      data: { project_id: projectId, ref_source: finalRefSource, ref_id: finalRefId, fields },
    }] : [],
  };
}
