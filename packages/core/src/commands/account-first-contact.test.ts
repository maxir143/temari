import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, memberships, users } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

function accountContext(accountId: string, scopes: CommandContext['scopes']): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: newId() },
    correlationId: 'cmd_test',
    scopes,
  };
}

async function seedAccount(db: Db): Promise<{ accountId: string; userId: string }> {
  const accountId = newId();
  const userId = newId();
  await db.insert(accounts).values({
    id: accountId,
    name: 'Test broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  await db.insert(users).values({ id: userId, email: `owner-${userId}@example.com` });
  await db.insert(memberships).values({ accountId, userId, role: 'owner' });
  return { accountId, userId };
}

describe('account.first_contact_set', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('defaults to off and sets auto through the command, exposed in account.me', async () => {
    const { accountId } = await seedAccount(db);
    const readCtx = accountContext(accountId, ['leads:read']);
    const writeCtx = accountContext(accountId, ['connections:write']);
    const me = () => executeQuery(db, 'account.me', {}, readCtx) as Promise<{
      account: { first_contact: string };
    }>;

    expect((await me()).account.first_contact).toBe('off');

    expect(await executeCommand(db, 'account.first_contact_set', { setting: 'auto' }, writeCtx))
      .toEqual({ setting: 'auto' });
    expect((await me()).account.first_contact).toBe('auto');

    await executeCommand(db, 'account.first_contact_set', { setting: 'off' }, writeCtx);
    expect((await me()).account.first_contact).toBe('off');
  });

  it('forbids an agent-scoped key from setting first contact', async () => {
    const { accountId } = await seedAccount(db);
    const ctx = accountContext(accountId, ['leads:read', 'leads:write']);

    await expect(executeCommand(db, 'account.first_contact_set', { setting: 'auto' }, ctx))
      .rejects.toMatchObject({ code: 'forbidden' });
    const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(account?.firstContact).toBe('off');
  });
});
