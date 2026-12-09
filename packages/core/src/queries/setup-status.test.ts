import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import {
  accountSecrets,
  accounts,
  agentAvailability,
  leads,
  modelSlots,
  setupState,
  users,
  webhookSubscriptions,
} from '../db/schema.ts';
import { ROLE_SCOPES } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

type Status = {
  guide_started_at: string | null;
  steps: { key: string; done: boolean; human_action: string | null; hint: string }[];
  next_step: string | null;
};

type Seeded = { accountId: string; userId: string; ctx: CommandContext };

async function seed(db: Db): Promise<Seeded> {
  const accountId = newId();
  const userId = newId();
  await db.insert(accounts).values({
    id: accountId,
    name: 'Status broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  await db.insert(users).values({ id: userId, email: `${userId}@example.com` });
  return {
    accountId,
    userId,
    ctx: {
      accountId,
      actor: { type: 'api_key', id: newId() },
      correlationId: 'setup_status_test',
      scopes: ROLE_SCOPES.owner,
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
    createdBy: seeded.userId,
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
    userId: seeded.userId,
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
    expect(empty.guide_started_at).toBeNull();
    expect(empty.steps.map((step) => step.key)).toEqual([
      'guide_started',
      'model_configured',
      'availability_set',
      'webhook_created',
      'first_lead',
      'key_exchanged',
    ]);
    expect(empty.steps.every((step) => !step.done)).toBe(true);
    expect(empty.next_step).toBe('guide_started');
    expect(empty.steps.at(-1)?.human_action).toBe('/ajustes/agente');
  });

  it('advances one step at a time and points the human at the exchange', async () => {
    const started = (await executeCommand(db, 'setup.start', {}, seeded.ctx)) as {
      started_at: string;
    };
    const afterStart = await status(db, seeded);
    expect(afterStart.guide_started_at).toBe(started.started_at);
    expect(afterStart.next_step).toBe('model_configured');

    await configure(db, seeded);
    const configured = await status(db, seeded);
    expect(configured.steps.filter((step) => step.done).map((step) => step.key)).toEqual([
      'guide_started',
      'model_configured',
      'availability_set',
      'webhook_created',
      'first_lead',
    ]);
    expect(configured.next_step).toBe('key_exchanged');
    expect(configured.steps.at(-1)).toMatchObject({
      key: 'key_exchanged',
      done: false,
      human_action: '/ajustes/agente',
    });
  });

  it('reports all steps done once the setup key was exchanged', async () => {
    await configure(db, seeded);
    await db.insert(setupState).values({
      accountId: seeded.accountId,
      guideStartedAt: new Date(),
      exchangedAt: new Date(),
    });

    const result = await status(db, seeded);
    expect(result.steps.every((step) => step.done)).toBe(true);
    expect(result.steps.at(-1)?.human_action).toBeNull();
    expect(result.next_step).toBeNull();
  });

  it('ignores another account setup state', async () => {
    const other = await seed(db);
    await executeCommand(db, 'setup.start', {}, other.ctx);

    expect((await status(db, seeded)).guide_started_at).toBeNull();
    const [row] = await db
      .select()
      .from(setupState)
      .where(eq(setupState.accountId, other.accountId));
    expect(row).toBeDefined();
  });
});
