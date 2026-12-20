import { z } from 'zod';
import { ModelSlot, SecretProvider } from '../common.ts';

/** A slot binds one app purpose to one model id and one account secret. */
export const modelSlotSet = {
  name: 'model_slot.set',
  description: "Call to bind an app purpose to a model and one of the account's secrets. Replaces the slot's current binding; the secret must belong to the account, and one secret can back several slots.",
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
  description: 'Call to unbind an app purpose from its model and secret. Removes the slot binding only and leaves the secret untouched.',
  input: z.object({ slot: ModelSlot }),
  output: z.object({ cleared: z.literal(true) }),
} as const;
