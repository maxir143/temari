import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, setupState } from '../db/schema.ts';
import { ROLE_SCOPES } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createTestDb } from '../testing.ts';

describe('setup.start', () => {
  let db: Db;
  let accountId: string;
  let ctx: CommandContext;

  beforeEach(async () => {
    db = await createTestDb();
    accountId = newId();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Setup broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    ctx = {
      accountId,
      actor: { type: 'api_key', id: newId() },
      correlationId: 'setup_start_test',
      scopes: ROLE_SCOPES.owner,
    };
  });

  it('persists the first start and repeats it as a no-op', async () => {
    const first = (await executeCommand(db, 'setup.start', {}, ctx)) as {
      started_at: string;
      already_started: boolean;
    };
    expect(first.already_started).toBe(false);

    const [row] = await db.select().from(setupState);
    expect(row?.guideStartedAt.toISOString()).toBe(first.started_at);
    expect(row?.exchangedAt).toBeNull();

    const second = (await executeCommand(db, 'setup.start', {}, ctx)) as {
      started_at: string;
      already_started: boolean;
    };
    expect(second).toEqual({ started_at: first.started_at, already_started: true });
    expect(await db.select().from(setupState)).toHaveLength(1);
  });
});
