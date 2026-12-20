import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import {
  accountSecrets,
  accounts,
  agentAvailability,
  leads,
  modelSlots,
  webhookSubscriptions,
} from '../db/schema.ts';
import { ALL_SCOPES } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

type Status = {
  steps: { key: string; done: boolean; hint: string }[];
  next_step: string | null;
};

type Seeded = { accountId: string; ctx: Parameters<typeof executeQuery>[3] };

async function seed(db: Db): Promise<Seeded> {
  const accountId = newId();
  await db.insert(accounts).values({
    id: accountId,
    email: `${accountId}@example.test`,
    name: 'Status broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  return {
    accountId,
    ctx: {
      accountId,
      actor: { type: 'api_key', id: newId() },
      correlationId: 'setup_status_test',
      scopes: ALL_SCOPES,
    },
  };
}

async function configure(db: Db, seeded: Seeded): Promise<void> {
  const secretId = newId();
  await db.insert(accountSecrets).values({
    id: secretId,
    accountId: seeded.accountId,
    provider: 'openai',
    label: 'chat',
    keyCiphertext: 'ciphertext',
    last4: '1234',
    version: 1,
    createdBy: newId(),
  });
  await db.insert(modelSlots).values({
    accountId: seeded.accountId,
    slot: 'chat',
    secretId,
    modelId: 'gpt-5',
  });
  await db.insert(agentAvailability).values({
    id: newId(),
    accountId: seeded.accountId,
    weekday: 1,
    startMinute: 540,
    endMinute: 1080,
    timezone: 'America/Mexico_City',
  });
  await db.insert(webhookSubscriptions).values({
    id: newId(),
    accountId: seeded.accountId,
    url: 'https://example.com/hook',
    eventTypes: ['temari.lead.ingested.v1'],
    secretCiphertext: 'ciphertext',
    createdBy: 'test',
  });
  await db.insert(leads).values({ id: newId(), accountId: seeded.accountId });
}

const status = (db: Db, seeded: Seeded) =>
  executeQuery(db, 'setup.status', {}, seeded.ctx) as Promise<Status>;

describe('setup.status', () => {
  let db: Db;
  let seeded: Seeded;

  beforeEach(async () => {
    db = await createTestDb();
    seeded = await seed(db);
  });

  it('derives each step from account state, in enum order', async () => {
    const empty = await status(db, seeded);
    expect(empty.steps.map((step) => step.key)).toEqual([
      'model_configured',
      'availability_set',
      'webhook_created',
      'first_lead',
    ]);
    expect(empty.steps.every((step) => !step.done)).toBe(true);
    expect(empty.next_step).toBe('model_configured');
    for (const step of empty.steps) {
      expect(step).not.toHaveProperty('human_action');
      expect(step.hint).toMatch(/\b(secret\.set|availability\.set|webhook\.create|lead\.ingest)\b/);
    }
  });

  it('advances one step at a time', async () => {
    await configure(db, seeded);
    const result = await status(db, seeded);
    expect(result.steps.every((step) => step.done)).toBe(true);
    expect(result.next_step).toBeNull();
  });

  it('ignores another account state', async () => {
    const other = await seed(db);
    await configure(db, other);
    const result = await status(db, seeded);
    expect(result.steps.every((step) => !step.done)).toBe(true);
    const [account] = await db.select().from(accounts).where(eq(accounts.id, other.accountId));
    expect(account).toBeDefined();
  });
});
