import { readFile } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, apiKeys, idempotencyKeys, memberships, otpCodes, users } from '../db/schema.ts';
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

  it('scrubs secret idempotency results when the custom migration runs', async () => {
    const accountId = newId();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Test account',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    const secretCommands = [
      'apikey.issue',
      'auth.otp_verify',
      'connection.create',
      'webhook.create',
    ];
    await db.insert(idempotencyKeys).values([
      ...secretCommands.map((command) => ({
        accountId,
        key: `secret-${command}`,
        command,
        result: { api_key: `tmr_secret_${command}` },
      })),
      { accountId, key: 'plain', command: 'lead.list', result: { ok: true } },
    ]);

    // The test kit migrates from scratch, so the one-off scrub SQL is run directly.
    const migration = await readFile(
      new URL('../../drizzle/0026_scrub_secret_idempotency.sql', import.meta.url),
      'utf8',
    );
    await db.execute(sql.raw(migration));

    const rows = await db.select().from(idempotencyKeys);
    expect(rows).toHaveLength(secretCommands.length + 1);
    for (const command of secretCommands) {
      expect(rows.find((row) => row.key === `secret-${command}`)?.result).toBeNull();
    }
    expect(rows.find((row) => row.key === 'plain')?.result).toEqual({ ok: true });
  });
});
