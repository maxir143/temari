import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { memberships, users } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';

/** Owner/admin emails for a lane alert, scoped so RLS cannot widen the audience. */
export async function loadAlertRecipients(db: Db, accountId: string): Promise<string[]> {
  return withAccount(db, accountId, async (tx) => {
    const rows = await tx
      .select({ email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(
        eq(memberships.accountId, accountId),
        inArray(memberships.role, ['owner', 'admin']),
      ));
    return rows.map((row) => row.email);
  });
}
