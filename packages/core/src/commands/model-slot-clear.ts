import { modelSlotClear } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { modelSlots } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const modelSlotClearHandler: Handler = async (tx, input, ctx) => {
  const parsed = modelSlotClear.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  await tx.delete(modelSlots).where(and(
    eq(modelSlots.accountId, ctx.accountId),
    eq(modelSlots.slot, parsed.slot),
  ));
  return { output: { cleared: true }, events: [] };
};
