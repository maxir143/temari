import type { Db } from '../db/client.ts';
import { withAccount } from '../db/scope.ts';
import { decryptSecret, type SecretKey } from '../secrets.ts';

/** Read the account's BYOK key for one assistant run. Never called outside a worker job. */
export async function loadAssistantApiKey(
  db: Db,
  accountId: string,
  secretsKey: SecretKey,
): Promise<string | null> {
  const row = await withAccount(db, accountId, (tx) =>
    tx.query.assistantKeys.findFirst({
      where: (fields, ops) => ops.eq(fields.accountId, accountId),
    }));
  if (!row) return null;
  return decryptSecret(row.keyCiphertext, secretsKey);
}
