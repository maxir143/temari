import { secretRotate } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accountSecrets } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';
import { decodeSecretsKey, encryptSecret, type SecretKey } from '../secrets.ts';

/** Rotation overwrites one ciphertext with a fresh IV and bumps the version. No old value is retained. */
export function createSecretRotateHandler(secretsKey: SecretKey): Handler {
  return async (tx, input, ctx) => {
    const parsed = secretRotate.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');

    const existing = await tx.query.accountSecrets.findFirst({
      where: (fields, ops) => and(
        eq(fields.id, parsed.secret_id),
        eq(fields.accountId, ctx.accountId!),
      ),
    });
    if (!existing) throw new CommandError('not_found', 'secret_not_found');

    const last4 = parsed.value.slice(-4);
    const version = existing.version + 1;
    await tx.update(accountSecrets).set({
      keyCiphertext: encryptSecret(parsed.value, secretsKey),
      last4,
      version,
      // Omitted metadata means "keep"; provided means replace with the parsed object.
      ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
      rotatedAt: new Date(),
      createdBy: String(ctx.actor.id).slice(0, 200),
    }).where(and(
      eq(accountSecrets.id, parsed.secret_id),
      eq(accountSecrets.accountId, ctx.accountId),
    ));

    return {
      output: {
        secret_id: parsed.secret_id,
        provider: existing.provider,
        label: existing.label,
        last4,
        version,
      },
      events: [],
    };
  };
}

export const secretRotateHandler: Handler = (tx, input, ctx) =>
  createSecretRotateHandler(decodeSecretsKey(process.env.SECRETS_KEY))(tx, input, ctx);
