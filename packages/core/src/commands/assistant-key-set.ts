import { assistantKeySet } from '@temari/contracts';
import { assistantKeys } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';
import { decodeSecretsKey, encryptSecret, type SecretKey } from '../secrets.ts';

/** First key for an account. Rotation is a separate command so a typo cannot silently replace a working key. */
export function createAssistantKeySetHandler(secretsKey: SecretKey): Handler {
  return async (tx, input, ctx) => {
    const parsed = assistantKeySet.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');

    const existing = await tx.query.assistantKeys.findFirst({
      where: (fields, ops) => ops.eq(fields.accountId, ctx.accountId!),
    });
    if (existing) throw new CommandError('invalid_input', 'already_configured');

    const last4 = parsed.api_key.slice(-4);
    await tx.insert(assistantKeys).values({
      accountId: ctx.accountId,
      keyCiphertext: encryptSecret(parsed.api_key, secretsKey),
      last4,
      version: 1,
      createdBy: String(ctx.actor.id).slice(0, 200),
    });
    return { output: { last4, version: 1 }, events: [] };
  };
}

export const assistantKeySetHandler: Handler = (tx, input, ctx) =>
  createAssistantKeySetHandler(decodeSecretsKey(process.env.SECRETS_KEY))(tx, input, ctx);
