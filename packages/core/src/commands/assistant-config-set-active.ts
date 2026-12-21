import { assistantConfigSetActive } from '@temari/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { accounts, assistantConfigs } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** Replaces the active set of one playbook; all ids must share it, and pins never move. */
export const assistantConfigSetActiveHandler: Handler = async (tx, input, ctx) => {
  const parsed = assistantConfigSetActive.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  // UUID hex is case-insensitive and Postgres returns lowercase, so normalize
  // before comparing: A1B2... and a1b2... are the same config, not two.
  const configIds = parsed.config_ids.map((id) => id.toLowerCase());

  // Same first lock as create and overwrite, so a concurrent create('replace')
  // cannot interleave and leave both selections active.
  await tx.select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .for('update');

  const owned = await tx.select({ id: assistantConfigs.id, playbook: assistantConfigs.playbook })
    .from(assistantConfigs)
    .where(and(
      eq(assistantConfigs.accountId, ctx.accountId),
      inArray(assistantConfigs.id, configIds),
    ));
  if (new Set(owned.map((row) => row.id)).size !== new Set(configIds).size) {
    throw new CommandError('invalid_input', 'every config_id must belong to the account');
  }
  const playbooks = new Set(owned.map((row) => row.playbook));
  if (playbooks.size !== 1) {
    throw new CommandError('invalid_input', 'every config_id must share one playbook');
  }

  await tx.update(assistantConfigs)
    .set({ isActive: false })
    .where(and(
      eq(assistantConfigs.accountId, ctx.accountId),
      eq(assistantConfigs.playbook, [...playbooks][0]!),
    ));
  await tx.update(assistantConfigs)
    .set({ isActive: true })
    .where(inArray(assistantConfigs.id, owned.map((row) => row.id)));

  return { output: { config_ids: parsed.config_ids }, events: [] };
};
