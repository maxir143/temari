import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, apiKeys, memberships, otpCodes, users } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { createOtpHasher } from '../identity.ts';
import type { CommandContext } from '../pipeline.ts';
import { executeCommand } from '../pipeline.ts';
import { createTestDb } from '../testing.ts';

const otpHash = createOtpHasher(Buffer.alloc(32, 7));

const systemCtx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};

const past = new Date(Date.now() - 60_000);
const future = new Date(Date.now() + 60 * 60_000);

async function seedAccount(db: Db, email: string): Promise<{ accountId: string; userId: string }> {
  const accountId = newId();
  const userId = newId();
  await db.insert(accounts).values({
    id: accountId,
    name: 'Test account',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  await db.insert(users).values({ id: userId, email });
  await db.insert(memberships).values({ accountId, userId, role: 'owner' });
  return { accountId, userId };
}

function seedKey(
  id: string,
  accountId: string,
  userId: string,
  name: string,
  expiresAt: Date,
) {
  return {
    id,
    accountId,
    createdByUserId: userId,
    name,
    prefix: `tmr_${id.slice(0, 8)}`,
    keyHash: `hash_${id}`,
    scopes: ['leads:read'],
    expiresAt,
  };
}

describe('session cleanup', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('purges only the logging-in user expired panel sessions', async () => {
    const email = 'purge.owner@example.com';
    const { accountId, userId } = await seedAccount(db, email);
    const other = await seedAccount(db, 'purge.other@example.com');
    const expiredOne = newId();
    const expiredTwo = newId();
    const unexpiredSession = newId();
    const normalKey = newId();
    const otherExpired = newId();
    await db.insert(apiKeys).values([
      seedKey(expiredOne, accountId, userId, 'panel session', past),
      seedKey(expiredTwo, accountId, userId, 'panel session', past),
      seedKey(unexpiredSession, accountId, userId, 'panel session', future),
      seedKey(normalKey, accountId, userId, 'Integration', past),
      seedKey(otherExpired, other.accountId, other.userId, 'panel session', past),
    ]);

    const codeId = newId();
    const code = '314159';
    await db.insert(otpCodes).values({
      id: codeId,
      email,
      codeHash: otpHash(codeId, code),
      expiresAt: future,
    });

    const result = await executeCommand(
      db,
      'auth.otp_verify',
      { email, code, session: true },
      systemCtx,
    );
    expect(result).toMatchObject({ account_id: accountId, user_id: userId, created: false });

    const remaining = (await db.select({ id: apiKeys.id }).from(apiKeys)).map((row) => row.id);
    expect(remaining).toHaveLength(4);
    for (const id of [expiredOne, expiredTwo]) expect(remaining).not.toContain(id);
    for (const id of [unexpiredSession, normalKey, otherExpired]) expect(remaining).toContain(id);
  });
});
