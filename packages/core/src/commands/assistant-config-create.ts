import { assistantConfigCreate } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { knobsToColumns } from '../assistant/knobs.ts';
import { namedCalendar } from '../calendar.ts';
import { accounts, assistantConfigs } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

/**
 * `replace` makes the new version the only active one of its playbook; `add`
 * keeps that playbook's active set and joins the new version to it.
 */
export const assistantConfigCreateHandler: Handler = async (tx, input, ctx) => {
  const parsed = assistantConfigCreate.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  // Lock the account row so concurrent saves cannot take the same version number.
  await tx.select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId))
    .for('update');

  const [maxRow] = await tx.select({ max: sql<number | null>`max(${assistantConfigs.version})` })
    .from(assistantConfigs)
    .where(eq(assistantConfigs.accountId, ctx.accountId));
  const version = (maxRow?.max ?? 0) + 1;
  if (parsed.knobs.calendar !== null) await namedCalendar(tx, ctx.accountId, parsed.knobs.calendar);

  if (parsed.activation === 'replace') {
    await tx.update(assistantConfigs)
      .set({ isActive: false })
      .where(and(
        eq(assistantConfigs.accountId, ctx.accountId),
        eq(assistantConfigs.playbook, parsed.playbook),
      ));
  }

  const [inserted] = await tx.insert(assistantConfigs).values({
    id: newId(),
    accountId: ctx.accountId,
    version,
    playbook: parsed.playbook,
    ...knobsToColumns(parsed.knobs),
    isActive: true,
    createdBy: ctx.actor,
  }).returning({ id: assistantConfigs.id });

  return { output: { config_id: inserted!.id, version }, events: [] };
};
