import { tokenUsageRecord } from '@temari/contracts';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountA,
  accountB,
  freshDb,
  systemActor,
  userActor,
} from '../conversations/test-support.ts';
import { tokenUsage } from '../db/schema.ts';
import { withAccount } from '../db/scope.ts';
import { executeCommand } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string, actor: CommandContext['actor'] = systemActor): CommandContext {
  return {
    accountId,
    actor,
    correlationId: 'token_usage_test',
    scopes: ['leads:write'],
  };
}

describe('token_usage.record', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds to the same day row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
    const db = await freshDb();

    await expect(executeCommand(db, 'token_usage.record', {
      input_tokens: 120, output_tokens: 30,
    }, context(accountA))).resolves.toEqual({ day: '2026-12-20' });
    await executeCommand(db, 'token_usage.record', {
      input_tokens: 80, output_tokens: 20,
    }, context(accountA));

    const rows = await db.select().from(tokenUsage);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      accountId: accountA,
      day: '2026-12-20',
      inputTokens: 200,
      outputTokens: 50,
    });
  });

  it('creates a separate row on the next UTC day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T23:59:59Z'));
    const db = await freshDb();
    await executeCommand(db, 'token_usage.record', {
      input_tokens: 10, output_tokens: 4,
    }, context(accountA));

    vi.setSystemTime(new Date('2026-12-21T00:00:01Z'));
    await executeCommand(db, 'token_usage.record', {
      input_tokens: 7, output_tokens: 3,
    }, context(accountA));

    const rows = await db.select().from(tokenUsage).orderBy(tokenUsage.day);
    expect(rows.map(({ day, inputTokens, outputTokens }) => ({ day, inputTokens, outputTokens })))
      .toEqual([
        { day: '2026-12-20', inputTokens: 10, outputTokens: 4 },
        { day: '2026-12-21', inputTokens: 7, outputTokens: 3 },
      ]);
  });

  it('is tenant scoped', async () => {
    const db = await freshDb();
    await executeCommand(db, 'token_usage.record', {
      input_tokens: 12, output_tokens: 5,
    }, context(accountA));

    await withAccount(db, accountB, async (tx) => {
      expect(await tx.select().from(tokenUsage)).toEqual([]);
    });
    await expect(withAccount(db, accountB, (tx) => tx.insert(tokenUsage).values({
      accountId: accountA,
      day: '2026-12-20',
      inputTokens: 1,
      outputTokens: 1,
    }))).rejects.toThrow();

    const [rls] = (await db.execute(sql`
      select relrowsecurity, relforcerowsecurity from pg_class
      where oid = 'public.token_usage'::regclass
    `)).rows as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it('rejects a user actor and invalid token counts', async () => {
    const db = await freshDb();
    await expect(executeCommand(db, 'token_usage.record', {
      input_tokens: 1, output_tokens: 1,
    }, context(accountA, userActor))).rejects.toMatchObject({ code: 'forbidden' });
    expect(tokenUsageRecord.input.safeParse({ input_tokens: -1, output_tokens: 0 }).success)
      .toBe(false);
    expect(tokenUsageRecord.input.safeParse({ input_tokens: 0, output_tokens: -1 }).success)
      .toBe(false);
  });
});
