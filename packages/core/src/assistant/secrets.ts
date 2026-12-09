import { ModelSlot, SecretProvider } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { withAccount } from '../db/scope.ts';
import { accountSecrets, modelSlots } from '../db/schema.ts';
import { decryptSecret, type SecretKey } from '../secrets.ts';

/** Decrypt one account secret inside tenant scope. Never called outside a worker job. */
export async function loadAccountSecret(
  db: Db,
  accountId: string,
  secretId: string,
  secretsKey: SecretKey,
): Promise<string | null> {
  const row = await withAccount(db, accountId, (tx) =>
    tx.query.accountSecrets.findFirst({
      where: (fields, ops) => and(
        eq(fields.id, secretId),
        eq(fields.accountId, accountId),
      ),
    }));
  if (!row) return null;
  return decryptSecret(row.keyCiphertext, secretsKey);
}

export type ResolvedModelSlot = {
  slot: ModelSlot;
  secretId: string;
  provider: SecretProvider;
  modelId: string;
  apiKey: string;
  /** OpenAI-compatible endpoint from the secret's `base_url` metadata. */
  baseUrl?: string;
};

/** Resolve one app purpose to its secret and model id inside tenant scope. */
export async function loadModelSlot(
  db: Db,
  accountId: string,
  slot: ModelSlot,
  secretsKey: SecretKey,
): Promise<ResolvedModelSlot | null> {
  return withAccount(db, accountId, async (tx) => {
    const bound = await tx.query.modelSlots.findFirst({
      where: (fields, ops) => and(
        eq(fields.accountId, accountId),
        eq(fields.slot, slot),
      ),
    });
    if (!bound) return null;
    const secret = await tx.query.accountSecrets.findFirst({
      where: (fields, ops) => and(
        eq(fields.id, bound.secretId),
        eq(fields.accountId, accountId),
      ),
    });
    if (!secret) return null;
    const provider = SecretProvider.safeParse(secret.provider);
    if (!provider.success) return null;
    const baseUrl = secret.metadata.base_url;
    return {
      slot: ModelSlot.parse(bound.slot),
      secretId: bound.secretId,
      provider: provider.data,
      modelId: bound.modelId,
      apiKey: decryptSecret(secret.keyCiphertext, secretsKey),
      ...(typeof baseUrl === 'string' ? { baseUrl } : {}),
    };
  });
}

/** Convenience for the common case: one labelled secret per provider. */
export function loadLabelledSecret(
  db: Db,
  accountId: string,
  label: string,
  secretsKey: SecretKey,
): Promise<string | null> {
  return withAccount(db, accountId, async (tx) => {
    const row = await tx.query.accountSecrets.findFirst({
      where: (fields, ops) => and(
        eq(fields.accountId, accountId),
        eq(fields.label, label),
      ),
    });
    return row ? decryptSecret(row.keyCiphertext, secretsKey) : null;
  });
}
