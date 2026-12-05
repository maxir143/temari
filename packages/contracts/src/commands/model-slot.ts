import { z } from 'zod';
import { ModelSlot, SecretProvider } from '../common.ts';

/** A slot binds one app purpose to one model id and one account secret. */
export const modelSlotSet = {
  name: 'model_slot.set',
  input: z.object({
    slot: ModelSlot,
    secret_id: z.uuid(),
    model_id: z.string().trim().min(1).max(200).regex(/^\S+$/),
  }),
  output: z.object({
    slot: ModelSlot,
    secret_id: z.uuid(),
    provider: SecretProvider,
    model_id: z.string(),
  }),
} as const;

export const modelSlotClear = {
  name: 'model_slot.clear',
  input: z.object({ slot: ModelSlot }),
  output: z.object({ cleared: z.literal(true) }),
} as const;
