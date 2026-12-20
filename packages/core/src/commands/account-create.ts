import { and, eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { cleanMetadata } from '../metadata.ts';
import type { EmittedEvent, Tx } from '../pipeline.ts';

export async function createAccount(
  tx: Tx,
  input: {
    name: string;
    country: 'MX' | 'ES';
    timezone: string;
    ref_source?: string;
    ref_id?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ accountId: string; event: EmittedEvent }> {
  const ref = input.ref_source !== undefined && input.ref_id !== undefined
    ? { source: input.ref_source, id: input.ref_id }
    : null;
  if (ref) {
    const [taken] = await tx.select({ id: accounts.id }).from(accounts).where(and(
      eq(accounts.refSource, ref.source),
      eq(accounts.refId, ref.id),
    )).limit(1);
    if (taken) throw new CommandError('invalid_input', 'account_ref_taken');
  }
  const accountId = newId();

  await tx.insert(accounts).values({
    id: accountId,
    name: input.name,
    country: input.country,
    timezone: input.timezone,
    metadata: cleanMetadata(input.metadata),
    refSource: ref?.source ?? null,
    refId: ref?.id ?? null,
  });

  return {
    accountId,
    event: {
      type: 'temari.account.created.v1',
      accountId,
      subject: `account/${accountId}`,
      data: {
        account_id: accountId,
        name: input.name,
        country: input.country,
        ref_source: ref?.source ?? null,
        ref_id: ref?.id ?? null,
      },
    },
  };
}
