import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, idempotencyKeys, outbox } from '../db/schema.ts';
import { createTestDb } from '../testing.ts';
import { hasActiveWebhookSubscription } from './active.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';

describe('hasActiveWebhookSubscription', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insert(accounts).values([
      { id: accountA, email: 'a@example.test', name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
      { id: accountB, email: 'b@example.test', name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
    ]);
  }, 30_000);

  it('detects no active subscription before a fan-out command is dispatched', async () => {
    const eventType = 'temari.lead.ingested.v1';
    expect(await hasActiveWebhookSubscription(db, accountA, eventType)).toBe(false);
    expect(await hasActiveWebhookSubscription(db, accountB, eventType)).toBe(false);
    // The worker returns here without a command, transaction write or idempotency row.
    expect(await db.select().from(outbox)).toEqual([]);
    expect(await db.select().from(idempotencyKeys)).toEqual([]);
  });
});
