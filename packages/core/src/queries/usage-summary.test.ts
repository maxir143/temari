import { describe, expect, it } from 'vitest';
import { accountA, accountB, context, freshDb } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { modelCalls } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeQuery } from './pipeline.ts';

async function addCall(db: Db, overrides: Partial<typeof modelCalls.$inferInsert> = {}): Promise<void> {
  await db.insert(modelCalls).values({
    id: newId(),
    accountId: accountA,
    purpose: 'reply',
    model: 'gpt-4o',
    slot: 'chat',
    provider: 'openai',
    promptVersion: 'reply.v8',
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 1,
    cacheWriteTokens: 2,
    reasoningTokens: 3,
    latencyMs: 100,
    outcome: 'ok',
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    ...overrides,
  });
}

describe('usage.summary', () => {
  it('groups by day, provider, model and slot, sums counters and keeps only the account rows in range', async () => {
    const db = await freshDb();
    await addCall(db, {
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 10,
      cacheWriteTokens: 5,
      reasoningTokens: 3,
    });
    await addCall(db, {
      createdAt: new Date('2026-12-01T23:30:00.000Z'),
      inputTokens: 50,
      outputTokens: 0,
      cacheReadTokens: 2,
      cacheWriteTokens: 0,
      reasoningTokens: 1,
      outcome: 'error',
      error: 'APICallError:429',
    });
    await addCall(db, {
      createdAt: new Date('2026-12-01T12:00:00.000Z'),
      model: 'gpt-4o-mini',
      inputTokens: 30,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    });
    await addCall(db, {
      createdAt: new Date('2026-12-02T00:00:00.000Z'),
      provider: 'anthropic',
      model: 'claude-sonnet',
      inputTokens: 200,
      outputTokens: 40,
      cacheReadTokens: 7,
      cacheWriteTokens: 4,
      reasoningTokens: 9,
    });
    // Outside the inclusive day range.
    await addCall(db, {
      createdAt: new Date('2026-11-30T23:59:59.000Z'),
      inputTokens: 999,
    });
    await addCall(db, {
      createdAt: new Date('2026-12-03T00:00:00.000Z'),
      inputTokens: 999,
    });
    // Another account's row in range.
    await addCall(db, {
      accountId: accountB,
      createdAt: new Date('2026-12-01T11:00:00.000Z'),
      inputTokens: 500,
    });

    const result = await executeQuery(
      db,
      'usage.summary',
      { from: '2026-12-01', to: '2026-12-02' },
      context(accountA),
    );

    expect(result).toEqual({
      rows: [
        {
          day: '2026-12-02',
          provider: 'anthropic',
          model: 'claude-sonnet',
          slot: 'chat',
          calls: 1,
          error_calls: 0,
          input_tokens: 200,
          output_tokens: 40,
          cache_read_tokens: 7,
          cache_write_tokens: 4,
          reasoning_tokens: 9,
        },
        {
          day: '2026-12-01',
          provider: 'openai',
          model: 'gpt-4o',
          slot: 'chat',
          calls: 2,
          error_calls: 1,
          input_tokens: 150,
          output_tokens: 20,
          cache_read_tokens: 12,
          cache_write_tokens: 5,
          reasoning_tokens: 4,
        },
        {
          day: '2026-12-01',
          provider: 'openai',
          model: 'gpt-4o-mini',
          slot: 'chat',
          calls: 1,
          error_calls: 0,
          input_tokens: 30,
          output_tokens: 10,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
        },
      ],
      totals: [
        {
          provider: 'anthropic',
          calls: 1,
          error_calls: 0,
          input_tokens: 200,
          output_tokens: 40,
          cache_read_tokens: 7,
          cache_write_tokens: 4,
          reasoning_tokens: 9,
        },
        {
          provider: 'openai',
          calls: 3,
          error_calls: 1,
          input_tokens: 180,
          output_tokens: 30,
          cache_read_tokens: 12,
          cache_write_tokens: 5,
          reasoning_tokens: 4,
        },
      ],
    });

    const other = await executeQuery(
      db,
      'usage.summary',
      { from: '2026-12-01', to: '2026-12-02' },
      context(accountB),
    ) as { rows: Array<{ input_tokens: number }>; totals: Array<{ input_tokens: number }> };
    expect(other.rows).toHaveLength(1);
    expect(other.rows[0]?.input_tokens).toBe(500);
    expect(other.totals).toMatchObject([{ input_tokens: 500 }]);
  });

  it('rejects reversed, malformed and over-90-day ranges', async () => {
    const db = await freshDb();
    const ctx = context(accountA);

    await expect(executeQuery(db, 'usage.summary', {
      from: '2026-01-01', to: '2026-04-01',
    }, ctx)).resolves.toEqual({ rows: [], totals: [] });
    for (const input of [
      { from: '2026-01-01', to: '2026-04-02' },
      { from: '2026-12-02', to: '2026-12-01' },
      { from: 'not-a-date', to: '2026-12-01' },
    ]) {
      await expect(executeQuery(db, 'usage.summary', input, ctx))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
  });
});
