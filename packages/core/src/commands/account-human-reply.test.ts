import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestAccount, createTestDb } from '../testing.ts';

function accountContext(accountId: string, scopes: CommandContext['scopes']): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: newId() },
    correlationId: 'cmd_test',
    scopes,
  };
}

describe('account.human_reply_set', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('defaults to stop_assistant and sets require_stop through the command, exposed in account.me', async () => {
    const { accountId } = await createTestAccount(db);
    const readCtx = accountContext(accountId, ['leads:read']);
    const writeCtx = accountContext(accountId, ['connections:write']);
    const me = () => executeQuery(db, 'account.me', {}, readCtx) as Promise<{
      account: { human_reply: string };
    }>;

    expect((await me()).account.human_reply).toBe('stop_assistant');

    expect(await executeCommand(db, 'account.human_reply_set', { setting: 'require_stop' }, writeCtx))
      .toEqual({ setting: 'require_stop' });
    expect((await me()).account.human_reply).toBe('require_stop');

    await executeCommand(db, 'account.human_reply_set', { setting: 'stop_assistant' }, writeCtx);
    expect((await me()).account.human_reply).toBe('stop_assistant');
  });

  it('forbids an agent-scoped key from setting the human reply policy', async () => {
    const { accountId } = await createTestAccount(db);
    const ctx = accountContext(accountId, ['leads:read', 'leads:write']);

    await expect(executeCommand(db, 'account.human_reply_set', { setting: 'require_stop' }, ctx))
      .rejects.toMatchObject({ code: 'forbidden' });
    const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(account?.humanReply).toBe('stop_assistant');
  });
});
