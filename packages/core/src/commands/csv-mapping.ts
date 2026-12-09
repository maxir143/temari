import { csvMappingDelete, csvMappingSave } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { csvMappings } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { unknownTargets } from '../ingestion/transforms.ts';
import type { Handler } from '../pipeline.ts';

function checkTargets(input: ReturnType<typeof csvMappingSave.input.parse>): void {
  const unknown = unknownTargets(input.mapping, input.target);
  if (unknown.length > 0) {
    throw new CommandError('invalid_input', `Unknown target: ${unknown.join(', ')}`);
  }
}

export const csvMappingSaveHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvMappingSave.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  checkTargets(parsed);

  const patch = {
    target: parsed.target,
    name: parsed.name,
    mapping: parsed.mapping,
    // Never wiped by a save that omits it; `proven` stays system-set.
    ...(parsed.columns_hash !== undefined ? { columnsHash: parsed.columns_hash } : {}),
    updatedAt: new Date(),
  };

  if (parsed.mapping_id) {
    const [updated] = await tx.update(csvMappings).set(patch)
      .where(and(
        eq(csvMappings.id, parsed.mapping_id),
        eq(csvMappings.accountId, ctx.accountId),
      ))
      .returning({ id: csvMappings.id });
    if (!updated) throw new CommandError('not_found', 'mapping_not_found');
    return { output: { mapping_id: updated.id }, events: [] };
  }

  // A hash-bound template is unique per (account, target, columns_hash): update it in place.
  const [existing] = await tx.select({ id: csvMappings.id }).from(csvMappings)
    .where(and(
      eq(csvMappings.accountId, ctx.accountId),
      eq(csvMappings.target, parsed.target),
      parsed.columns_hash === undefined
        ? eq(csvMappings.name, parsed.name)
        : eq(csvMappings.columnsHash, parsed.columns_hash),
    ))
    .limit(1);
  if (existing) {
    await tx.update(csvMappings).set(patch).where(eq(csvMappings.id, existing.id));
    return { output: { mapping_id: existing.id }, events: [] };
  }

  const id = newId();
  await tx.insert(csvMappings).values({
    id,
    accountId: ctx.accountId,
    columnsHash: parsed.columns_hash ?? null,
    ...patch,
  });
  return { output: { mapping_id: id }, events: [] };
};

export const csvMappingDeleteHandler: Handler = async (tx, input, ctx) => {
  const parsed = csvMappingDelete.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [deleted] = await tx.delete(csvMappings)
    .where(and(
      eq(csvMappings.id, parsed.mapping_id),
      eq(csvMappings.accountId, ctx.accountId),
    ))
    .returning({ id: csvMappings.id });
  if (!deleted) throw new CommandError('not_found', 'mapping_not_found');
  return { output: { deleted: true as const }, events: [] };
};
