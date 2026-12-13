import { sql } from 'drizzle-orm';
import type { Db } from './client.ts';

// Tests and the migrate user are superusers, so RLS must be exercised as temari_app;
// in compose the app already logs in as temari_app (SET ROLE to itself is allowed), and
// `set local` keeps the role and account id inside one transaction.

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type ScopeFn<T> = (tx: Tx) => Promise<T>;
/** Only `repeatable read` is needed so far: several reads of one turn see one snapshot. */
export type ScopeOptions = { isolationLevel?: 'repeatable read' };

export async function withAccount<T>(
  db: Db,
  accountId: string,
  fn: ScopeFn<T>,
  options: ScopeOptions = {},
): Promise<T> {
  const run: ScopeFn<T> = async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE temari_app`);
    await tx.execute(sql`SELECT set_config('app.account_id', ${accountId}, true)`);
    return fn(tx);
  };
  // PGlite emits an empty `set transaction` when handed an empty config.
  return options.isolationLevel
    ? db.transaction(run, { isolationLevel: options.isolationLevel })
    : db.transaction(run);
}

export async function withSystem<T>(db: Db, fn: ScopeFn<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE temari_app`);
    return fn(tx);
  });
}
