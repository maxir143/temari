import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { accounts } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

/** Alert recipient is the account email, scoped so RLS cannot widen the audience. */
export async function loadAlertRecipients(db: Db, accountId: string): Promise<string[]> {
  return withAccount(db, accountId, async (tx) => {
    const [row] = await tx
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    return row ? [row.email] : [];
  });
}
