import { connectionLinkEasyBroker } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import { encryptSecret, type SecretKey } from '../secrets.ts';

export type ConnectionLinkEasyBrokerConfig = { secretsKey: SecretKey };

/** One EB customer key per account; replacing it revokes the old key immediately. */
export function createConnectionLinkEasyBrokerHandler(config: ConnectionLinkEasyBrokerConfig): Handler {
  return async (tx, input, ctx) => {
    const parsed = connectionLinkEasyBroker.input.parse(input);
    if (!ctx.accountId) throw new CommandError('forbidden');

    const credentials = encryptSecret(JSON.stringify({
      api_key: parsed.api_key,
      ...(parsed.base_url ? { base_url: parsed.base_url } : {}),
    }), config.secretsKey);

    // shortcut: hashtext collisions serialize unrelated accounts; upgrade to a partial unique index after reconciling legacy rows.
    // Serialize first-time links per account; no migration is needed to dedupe old rows.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ctx.accountId}))`);

    const [existing] = await tx
      .select({ id: connections.id })
      .from(connections)
      .where(and(
        eq(connections.accountId, ctx.accountId),
        eq(connections.source, 'easybroker'),
      ))
      .limit(1);

    const id = existing?.id ?? newId();
    if (existing) {
      // A new key can point at a different organization: the old watermark is meaningless.
      await tx.update(connections)
        .set({
          name: parsed.name, credentials, status: 'active',
          cursor: null, leaseOwner: null, leasedUntil: null,
        })
        .where(and(
          eq(connections.id, id),
          eq(connections.accountId, ctx.accountId),
        ));
    } else {
      await tx.insert(connections).values({
        id,
        accountId: ctx.accountId,
        source: 'easybroker',
        name: parsed.name,
        credentials,
        status: 'active',
      });
    }

    return { output: { connection_id: id }, events: [] };
  };
}
