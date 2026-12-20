import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestAccount, createTestDb } from '../testing.ts';

function contextWith(accountId: string, scopes: CommandContext['scopes']): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: newId() },
    correlationId: 'cmd_test',
    scopes,
  };
}

describe('account.visit_capacity_set', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('defaults to 1 and round-trips through account.me', async () => {
    const { accountId } = await createTestAccount(db);
    const readCtx = contextWith(accountId, ['leads:read']);
    const writeCtx = contextWith(accountId, ['connections:write']);
    const me = () => executeQuery(db, 'account.me', {}, readCtx) as Promise<{
      account: { visit_capacity: number };
    }>;

    expect((await me()).account.visit_capacity).toBe(1);

    expect(await executeCommand(db, 'account.visit_capacity_set', { visit_capacity: 4 }, writeCtx))
      .toEqual({ visit_capacity: 4 });
    expect((await me()).account.visit_capacity).toBe(4);
  });

  it('refuses out-of-range values and a key without connections:write', async () => {
    const { accountId } = await createTestAccount(db);
    const writeCtx = contextWith(accountId, ['connections:write']);
    const agentCtx = contextWith(accountId, ['leads:read', 'leads:write']);

    for (const visit_capacity of [0, 51]) {
      await expect(executeCommand(db, 'account.visit_capacity_set', { visit_capacity }, writeCtx))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
    await expect(executeCommand(db, 'account.visit_capacity_set', { visit_capacity: 2 }, agentCtx))
      .rejects.toMatchObject({ code: 'forbidden' });
  });
});
