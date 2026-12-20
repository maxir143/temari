import { accountCreate } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { ALL_SCOPES, insertApiKey } from '../identity.ts';
import { newId } from '../ids.ts';
import { cleanMetadata } from '../metadata.ts';
import type { EmittedEvent, Handler, Tx } from '../pipeline.ts';

export async function createAccount(
  tx: Tx,
  input: {
    email: string;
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
    email: input.email.trim().toLowerCase(),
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

export const accountCreateHandler: Handler = async (tx, input) => {
  const parsed = accountCreate.input.parse(input);
  const [existing] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.email, parsed.email))
    .limit(1);
  if (existing) throw new CommandError('conflict', 'account_exists');

  const { accountId, event } = await createAccount(tx, parsed);
  const key = await insertApiKey(tx, {
    accountId,
    name: 'owner',
    scopes: ALL_SCOPES,
  });
  return {
    output: {
      account_id: accountId,
      api_key: key.api_key,
      api_key_id: key.api_key_id,
    },
    events: [event],
  };
};
