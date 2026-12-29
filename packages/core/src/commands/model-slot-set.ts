import { modelSlotSet } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { modelSlots } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/** A slot may only reference a secret in the same account. */
export const modelSlotSetHandler: Handler = async (tx, input, ctx) => {
  const parsed = modelSlotSet.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const secret = await tx.query.accountSecrets.findFirst({
    where: (fields, _ops) => and(
      eq(fields.id, parsed.secret_id),
      eq(fields.accountId, ctx.accountId!),
    ),
  });
  if (!secret) throw new CommandError('not_found', 'secret_not_found');
  if (parsed.slot === 'transcripts' && secret.provider === 'anthropic') {
    throw new CommandError('invalid_input', 'provider_has_no_transcription');
  }

  await tx.insert(modelSlots).values({
    accountId: ctx.accountId,
    slot: parsed.slot,
    secretId: parsed.secret_id,
    modelId: parsed.model_id,
  }).onConflictDoUpdate({
    target: [modelSlots.accountId, modelSlots.slot],
    set: {
      secretId: parsed.secret_id,
      modelId: parsed.model_id,
      updatedAt: new Date(),
    },
  });

  return {
    output: {
      slot: parsed.slot,
      secret_id: parsed.secret_id,
      provider: secret.provider,
      model_id: parsed.model_id,
    },
    events: [],
  };
};
