import { beforeEach, describe, expect, it } from 'vitest';
import { waitlistEntries } from '../db/schema.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createTestDb } from '../testing.ts';

const ctx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};

describe('waitlist.join', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  const join = (input: Record<string, unknown>) =>
    executeCommand(db, 'waitlist.join', input, ctx);

  it('joins twice without updating the first entry', async () => {
    expect(await join({ email: 'ana@example.com' })).toEqual({ ok: true });
    expect(await join({ email: 'ana@example.com' })).toEqual({ ok: true });

    const entries = await db.select().from(waitlistEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ email: 'ana@example.com' });
  });

  it('stores one entry for the same email with different casing', async () => {
    await join({ email: 'Ana@Example.com' });
    await join({ email: 'ana@example.com' });

    const entries = await db.select().from(waitlistEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.email).toBe('ana@example.com');
  });
});
