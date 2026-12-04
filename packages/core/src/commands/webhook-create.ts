import { events, isInternalEvent, webhookCreate, type EventType } from '@temari/contracts';
import { randomBytes } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { accounts, webhookSubscriptions } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import { decodeSecretsKey, encryptSecret, type SecretKey } from '../secrets.ts';
import { checkWebhookUrl } from '../webhooks/url.ts';

const MAX_ACTIVE = 10;
// Read once when the command configuration is built.
const ALLOW_PRIVATE = process.env.WEBHOOK_ALLOW_PRIVATE === '1';

export type WebhookCreateConfig = {
  secretsKey: SecretKey;
  allowPrivate: boolean;
};

export function createWebhookCreateHandler(config: WebhookCreateConfig): Handler {
  return async (tx, input, ctx) => {
    const parsed = webhookCreate.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');

    for (const type of parsed.event_types) {
      if (!Object.hasOwn(events, type) || isInternalEvent(type as EventType)) {
        throw new CommandError('invalid_input', 'event_type_invalid');
      }
    }
    try {
      checkWebhookUrl(parsed.url, { allowPrivate: config.allowPrivate });
    } catch (error) {
      if (error instanceof CommandError && error.code === 'invalid_input') {
        throw new CommandError('invalid_input', 'url_blocked');
      }
      throw error;
    }

    // Serialize creates for this account so the count and insert cannot race.
    await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, ctx.accountId))
      .for('update');

    const [count] = await tx
      .select({ value: sql<number>`count(*)::int` })
      .from(webhookSubscriptions)
      .where(and(
        eq(webhookSubscriptions.accountId, ctx.accountId),
        eq(webhookSubscriptions.status, 'active'),
        isNull(webhookSubscriptions.deletedAt),
      ));
    if ((count?.value ?? 0) >= MAX_ACTIVE) {
      throw new CommandError('invalid_input', 'webhook_limit');
    }

    const id = newId();
    const secret = `whsec_${randomBytes(32).toString('base64')}`;
    await tx.insert(webhookSubscriptions).values({
      id,
      accountId: ctx.accountId,
      url: parsed.url,
      eventTypes: parsed.event_types,
      secretCiphertext: encryptSecret(secret, config.secretsKey),
      status: 'active',
      createdBy: ctx.actor.id,
    });

    return { output: { webhook_id: id, secret }, events: [] };
  };
}

/** shortcut: secrets key and private-URL flag are read from env at module load; upgrade when the API passes a config object into handlers. */
export const webhookCreateHandler: Handler = (tx, input, ctx) =>
  createWebhookCreateHandler({
    secretsKey: decodeSecretsKey(process.env.SECRETS_KEY),
    allowPrivate: ALLOW_PRIVATE,
  })(tx, input, ctx);
