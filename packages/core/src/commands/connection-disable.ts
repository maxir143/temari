import { connectionDisable } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { connections } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

/**
 * Disable one of the account's connections. The worker also uses it when a grant
 * is revoked; a broker must reconnect the mailbox or source after that.
 */
export const connectionDisableHandler: Handler = async (tx, input, ctx) => {
  const parsed = connectionDisable.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const conditions = [
    eq(connections.id, parsed.connection_id),
    eq(connections.accountId, ctx.accountId),
    eq(connections.status, 'active'),
  ];
  if (parsed.expected_credentials !== undefined) {
    conditions.push(eq(connections.credentials, parsed.expected_credentials));
  }

  const updated = await tx
    .update(connections)
    .set({ status: 'disabled' })
    .where(and(...conditions))
    .returning({ id: connections.id });
  if (updated.length > 0) return { output: { disabled: true }, events: [] };

  const [existing] = await tx
    .select({ id: connections.id })
    .from(connections)
    .where(and(
      eq(connections.id, parsed.connection_id),
      eq(connections.accountId, ctx.accountId),
    ))
    .limit(1);
  if (!existing) throw new CommandError('not_found', 'Connection not found');
  return { output: { disabled: false }, events: [] };
};
