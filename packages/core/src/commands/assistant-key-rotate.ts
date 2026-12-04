import { assistantKeyRotate } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { assistantKeys } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';
import { decodeSecretsKey, encryptSecret, type SecretKey } from '../secrets.ts';

/** Rotation overwrites one ciphertext with a fresh IV and bumps the version. No old key is retained. */
export function createAssistantKeyRotateHandler(secretsKey: SecretKey): Handler {
  return async (tx, input, ctx) => {
    const parsed = assistantKeyRotate.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');

    const existing = await tx.query.assistantKeys.findFirst({
      where: (fields, ops) => ops.eq(fields.accountId, ctx.accountId!),
    });
    if (!existing) throw new CommandError('invalid_input', 'not_configured');

    const last4 = parsed.api_key.slice(-4);
    await tx.update(assistantKeys).set({
      keyCiphertext: encryptSecret(parsed.api_key, secretsKey),
      last4,
      version: existing.version + 1,
      rotatedAt: new Date(),
      createdBy: String(ctx.actor.id).slice(0, 200),
    }).where(eq(assistantKeys.accountId, ctx.accountId));

    return { output: { last4, version: existing.version + 1 }, events: [] };
  };
}

export const assistantKeyRotateHandler: Handler = (tx, input, ctx) =>
  createAssistantKeyRotateHandler(decodeSecretsKey(process.env.SECRETS_KEY))(tx, input, ctx);
