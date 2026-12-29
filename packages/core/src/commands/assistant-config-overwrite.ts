import { AssistantKnobs, assistantConfigOverwrite } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { columnsToKnobs, knobsToColumns } from '../assistant/knobs.ts';
import { namedCalendar } from '../calendar.ts';
import { accounts, assistantConfigs, conversations } from '../db/schema.ts';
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

  // Lock the account row first (same order as create and set_active) so the cutoff
  // below cannot miss a pin assigned by a transaction still in flight. "No key
  // update" serializes against their FOR UPDATE, but unlike FOR UPDATE it does not
  // block the FOR KEY SHARE an inbound message takes for its account_id FK while it
  // still holds the conversation row that the cutoff below waits on.
  await tx.select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .for('no key update');

  const config = await tx.query.assistantConfigs.findFirst({
    where: (fields, ops) => ops.and(
      eq(fields.id, parsed.config_id),
      eq(fields.accountId, ctx.accountId!),
    ),
  });
  if (!config) throw new CommandError('not_found', 'config_not_found');

  // Patch semantics: an omitted knob keeps its stored value; the coupled knobs
  // (handoff message mode/text) validate on the merged result, not the patch alone.
  const merged = AssistantKnobs.safeParse({ ...columnsToKnobs(config), ...parsed.knobs });
  if (!merged.success) {
    throw new CommandError('invalid_input', 'Invalid assistant knobs', merged.error.issues);
  }
  if (parsed.knobs.calendar) await namedCalendar(tx, ctx.accountId, parsed.knobs.calendar);
  await tx.update(assistantConfigs).set({
    ...knobsToColumns(merged.data),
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
