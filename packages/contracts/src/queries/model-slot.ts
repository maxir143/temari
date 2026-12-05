import { z } from 'zod';
import { ModelSlot, SecretProvider } from '../common.ts';

/** All four slots are returned, so the panel can show the unconfigured ones too. */
export const modelSlotList = {
  name: 'model_slot.list',
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({
      slot: ModelSlot,
      secret_id: z.uuid().nullable(),
      provider: SecretProvider.nullable(),
      model_id: z.string().nullable(),
      secret_label: z.string().nullable(),
      last4: z.string().length(4).nullable(),
    })),
  }),
} as const;
