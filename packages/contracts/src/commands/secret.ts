import { z } from 'zod';
import { SecretMetadata, SecretProvider } from '../common.ts';

/** The value is never returned: only ciphertext is stored, and only last4 is shown. */
const value = z.string().trim().min(8).max(4096).regex(/^\S+$/);
const label = z.string().trim().min(1).max(40).regex(/^[\p{L}\p{N}._-]+$/u);

const stored = z.object({
  secret_id: z.uuid(),
  provider: SecretProvider,
  label,
  last4: z.string().length(4),
  version: z.int().min(1),
});

export const secretSet = {
  name: 'secret.set',
  input: z.object({
    provider: SecretProvider,
    label,
    value,
    metadata: SecretMetadata.default({}),
  }),
  output: stored,
} as const;

export const secretRotate = {
  name: 'secret.rotate',
  input: z.object({
    secret_id: z.uuid(),
    value,
    // Omitted means keep the current metadata; provided means replace it.
    metadata: SecretMetadata.optional(),
  }),
  output: stored,
} as const;

export const secretRemove = {
  name: 'secret.remove',
  input: z.object({ secret_id: z.uuid() }),
  output: z.object({ removed: z.literal(true) }),
} as const;
