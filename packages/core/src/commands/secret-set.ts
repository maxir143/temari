import { secretSet } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accountSecrets } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import { decodeSecretsKey, encryptSecret, type SecretKey } from '../secrets.ts';

/** First credential for a (provider, label). Rotation is separate so a typo cannot replace a working key. */
export function createSecretSetHandler(secretsKey: SecretKey): Handler {
  return async (tx, input, ctx) => {
    const parsed = secretSet.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');

    const existing = await tx.query.accountSecrets.findFirst({
      where: (fields, ops) => and(
        eq(fields.accountId, ctx.accountId!),
        eq(fields.provider, parsed.provider),
        eq(fields.label, parsed.label),
      ),
    });
    if (existing) throw new CommandError('invalid_input', 'already_configured');

    const secretId = newId();
    const last4 = parsed.value.slice(-4);
    await tx.insert(accountSecrets).values({
      id: secretId,
      accountId: ctx.accountId,
      provider: parsed.provider,
      label: parsed.label,
      keyCiphertext: encryptSecret(parsed.value, secretsKey),
      last4,
      version: 1,
      metadata: parsed.metadata,
      createdBy: String(ctx.actor.id).slice(0, 200),
    });
    return {
      output: {
        secret_id: secretId,
        provider: parsed.provider,
        label: parsed.label,
        last4,
        version: 1,
      },
      events: [],
    };
  };
}

export const secretSetHandler: Handler = (tx, input, ctx) =>
  createSecretSetHandler(decodeSecretsKey(process.env.SECRETS_KEY))(tx, input, ctx);
