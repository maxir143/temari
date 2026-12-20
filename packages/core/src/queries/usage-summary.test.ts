import { describe, expect, it } from 'vitest';
import { accountA, accountB, context, freshDb } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { tokenUsage } from '../db/schema.ts';
import { executeQuery } from './pipeline.ts';

async function addUsage(
  db: Db,
  values: { accountId?: string; day: string; inputTokens: number; outputTokens: number },
): Promise<void> {
  await db.insert(tokenUsage).values({
    accountId: values.accountId ?? accountA,
    day: values.day,
    inputTokens: values.inputTokens,
    outputTokens: values.outputTokens,
  });
}

describe('usage.summary', () => {
  it('groups by UTC day, sums counters and keeps only the account rows in range', async () => {
    const db = await freshDb();
    await addUsage(db, { day: '2026-12-01', inputTokens: 150, outputTokens: 25 });
    await addUsage(db, { day: '2026-12-02', inputTokens: 200, outputTokens: 40 });
    // Outside the inclusive day range.
    await addUsage(db, { day: '2026-11-30', inputTokens: 999, outputTokens: 1 });
    await addUsage(db, { day: '2026-12-03', inputTokens: 999, outputTokens: 1 });
    // Another account's row in range.
    await addUsage(db, {
      accountId: accountB, day: '2026-12-01', inputTokens: 500, outputTokens: 50,
    });

    const result = await executeQuery(
      db,
      'usage.summary',
      { from: '2026-12-01', to: '2026-12-02' },
      context(accountA),
    );

    expect(result).toEqual({
      rows: [
        { day: '2026-12-02', input_tokens: 200, output_tokens: 40 },
        { day: '2026-12-01', input_tokens: 150, output_tokens: 25 },
      ],
      totals: { input_tokens: 350, output_tokens: 65 },
    });

    const other = await executeQuery(
      db,
      'usage.summary',
      { from: '2026-12-01', to: '2026-12-02' },
      context(accountB),
    );
    expect(other).toEqual({
      rows: [{ day: '2026-12-01', input_tokens: 500, output_tokens: 50 }],
      totals: { input_tokens: 500, output_tokens: 50 },
    });
  });

  it('rejects reversed, malformed and over-90-day ranges', async () => {
    const db = await freshDb();
    const ctx = context(accountA);

    await expect(executeQuery(db, 'usage.summary', {
      from: '2026-01-01', to: '2026-04-01',
    }, ctx)).resolves.toEqual({ rows: [], totals: { input_tokens: 0, output_tokens: 0 } });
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
