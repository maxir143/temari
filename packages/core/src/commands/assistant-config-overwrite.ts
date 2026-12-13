import { assistantConfigOverwrite } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { knobsToColumns } from '../assistant/knobs.ts';
import { assistantConfigs, conversations } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/**
 * Mutates one version in place (the version number never changes) and cuts over
 * every conversation of the account pinned to it: `context_from = now()`, so the
 * model reads only messages after the cutover plus the session's saved facts.
 */
export const assistantConfigOverwriteHandler: Handler = async (tx, input, ctx) => {
  const parsed = assistantConfigOverwrite.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const config = await tx.query.assistantConfigs.findFirst({
    where: (fields, ops) => ops.and(
      eq(fields.id, parsed.config_id),
      eq(fields.accountId, ctx.accountId!),
    ),
  });
  if (!config) throw new CommandError('not_found', 'config_not_found');

  await tx.update(assistantConfigs).set({
    ...knobsToColumns(parsed.knobs),
    updatedAt: new Date(),
  }).where(and(
    eq(assistantConfigs.id, parsed.config_id),
    eq(assistantConfigs.accountId, ctx.accountId),
  ));

  // Cutover: pinned conversations restart from their saved facts; conversations
  // with no pin (built-in defaults) do not belong to this version and keep theirs.
  await tx.update(conversations)
    .set({ contextFrom: new Date(), updatedAt: new Date() })
    .where(and(
      eq(conversations.accountId, ctx.accountId),
      eq(conversations.assistantConfigId, parsed.config_id),
    ));

  return { output: { config_id: parsed.config_id, version: config.version }, events: [] };
};
