import { accounts } from '../db/schema.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent, Tx } from '../pipeline.ts';

export async function createAccount(
  tx: Tx,
  input: { name: string; country: 'MX' | 'ES'; timezone: string },
): Promise<{ accountId: string; event: EmittedEvent }> {
  const accountId = newId();

  await tx.insert(accounts).values({
    id: accountId,
    name: input.name,
    country: input.country,
    timezone: input.timezone,
  });

  return {
    accountId,
    event: {
      type: 'temari.account.created.v1',
      accountId,
      subject: `account/${accountId}`,
      data: { account_id: accountId, name: input.name, country: input.country },
    },
  };
}
