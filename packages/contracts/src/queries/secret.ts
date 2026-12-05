import { z } from 'zod';
import { SecretMetadata, SecretProvider } from '../common.ts';

/** Metadata only: ciphertext and the secret value never leave account scope. */
const item = z.object({
  secret_id: z.uuid(),
  provider: SecretProvider,
  label: z.string(),
  last4: z.string().length(4),
  version: z.int().min(1),
  metadata: SecretMetadata,
  created_at: z.iso.datetime(),
  rotated_at: z.iso.datetime(),
  in_use: z.boolean(),
});

export const secretGet = {
  name: 'secret.get',
  input: z.object({ secret_id: z.uuid() }),
  output: item,
} as const;

export const secretList = {
  name: 'secret.list',
  input: z.object({}),
  output: z.object({ items: z.array(item) }),
} as const;
