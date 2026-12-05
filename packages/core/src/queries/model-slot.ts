import { ModelSlot, modelSlotList } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accountSecrets, modelSlots } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

/** All four slots are returned so unused ones can be shown without a placeholder row. */
export const modelSlotListHandler: QueryHandler = async (tx, input, ctx) => {
  modelSlotList.input.parse(input);
  const rows = await tx.select({
    slot: modelSlots.slot,
    secretId: modelSlots.secretId,
    modelId: modelSlots.modelId,
    provider: accountSecrets.provider,
    label: accountSecrets.label,
    last4: accountSecrets.last4,
  }).from(modelSlots)
    .innerJoin(accountSecrets, eq(accountSecrets.id, modelSlots.secretId))
    .where(eq(modelSlots.accountId, ctx.accountId));

  const bySlot = new Map(rows.map((row) => [row.slot, row]));
  return {
    items: ModelSlot.options.map((slot) => {
      const row = bySlot.get(slot);
      return {
        slot,
        secret_id: row?.secretId ?? null,
        provider: row?.provider ?? null,
        model_id: row?.modelId ?? null,
        secret_label: row?.label ?? null,
        last4: row?.last4 ?? null,
      };
    }),
  };
};
