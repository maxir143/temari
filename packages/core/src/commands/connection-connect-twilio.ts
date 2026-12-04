import { connectionConnectTwilio } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import { decodeSecretsKey, encryptSecret, type SecretKey } from '../secrets.ts';

/**
 * shortcut: subaccount creation through Twilio's API comes with onboarding automation;
 * M2 takes the credentials instead of provisioning subaccounts.
 */
export function createConnectionConnectTwilioHandler(secretsKey: SecretKey): Handler {
  return async (tx, input, ctx) => {
    const parsed = connectionConnectTwilio.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');

    const credentials = encryptSecret(JSON.stringify({
      auth_token: parsed.auth_token,
      ...(parsed.whatsapp_from ? { whatsapp_from: parsed.whatsapp_from } : {}),
      ...(parsed.sms_from ? { sms_from: parsed.sms_from } : {}),
    }), secretsKey);

    const [row] = await tx.insert(connections).values({
      id: newId(),
      accountId: ctx.accountId,
      source: 'twilio',
      name: parsed.name,
      // One subaccount belongs to one Temari account; this uniqueness decides ownership.
      externalRef: parsed.account_sid,
      credentials,
      status: 'active',
    }).onConflictDoUpdate({
      target: [connections.source, connections.externalRef],
      set: {
        name: parsed.name,
        credentials,
        status: 'active',
      },
      where: eq(connections.accountId, ctx.accountId),
    }).returning({ id: connections.id });
    if (!row) throw new CommandError('forbidden');

    return { output: { connection_id: row.id }, events: [] };
  };
}

export const connectionConnectTwilioHandler: Handler = (tx, input, ctx) =>
  createConnectionConnectTwilioHandler(decodeSecretsKey(process.env.SECRETS_KEY))(tx, input, ctx);
