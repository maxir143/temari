import { projectUpsert } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { projects } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { CommandContext, EmittedEvent, Tx } from '../pipeline.ts';

type UpsertInput = z.infer<typeof projectUpsert.input>;
type Result = {
  output: z.infer<typeof projectUpsert.output>;
  events: EmittedEvent[];
};

/** The only writer of project state. No id = create; with id = account-scoped patch. */
export async function upsertProject(tx: Tx, input: UpsertInput, ctx: CommandContext): Promise<Result> {
  const accountId = ctx.accountId;
  if (!accountId) throw new CommandError('forbidden');

  if (!input.project_id) {
    const projectId = newId();
    await tx.insert(projects).values({
      id: projectId,
      accountId,
      name: input.name,
      description: input.description ?? null,
      developerName: input.developer_name ?? null,
    });
    return {
      output: { project_id: projectId, created: true, updated: false },
      events: [{
        type: 'temari.project.created.v1',
        accountId,
        subject: `project/${projectId}`,
        data: { project_id: projectId },
      }],
    };
  }

  const [existing] = await tx.select().from(projects).where(and(
    eq(projects.id, input.project_id),
    eq(projects.accountId, accountId),
  )).limit(1);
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
  if (fields.length > 0) {
    patch.updatedAt = new Date();
    await tx.update(projects).set(patch).where(and(
      eq(projects.id, input.project_id),
      eq(projects.accountId, accountId),
    ));
  }

  return {
    output: { project_id: input.project_id, created: false, updated: fields.length > 0 },
    events: fields.length > 0 ? [{
      type: 'temari.project.updated.v1',
      accountId,
      subject: `project/${input.project_id}`,
      data: { project_id: input.project_id, fields },
    }] : [],
  };
}
