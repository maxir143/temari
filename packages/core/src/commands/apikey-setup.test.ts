import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, apiKeys, memberships, setupState, users } from '../db/schema.ts';
import { authenticateApiKey, ROLE_SCOPES, type Role } from '../identity.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

type Seeded = { accountId: string; userId: string; keyId: string };

async function seed(db: Db, role: Role = 'owner'): Promise<Seeded> {
  const accountId = newId();
  const userId = newId();
  const keyId = newId();
  await db.insert(accounts).values({
    id: accountId,
    name: 'Setup broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  await db.insert(users).values({ id: userId, email: `${userId}@example.com` });
  await db.insert(memberships).values({ accountId, userId, role });
  await db.insert(apiKeys).values({
    id: keyId,
    accountId,
    createdByUserId: userId,
    name: 'Owner key',
    prefix: 'tmr_owner',
    keyHash: `hash-${keyId}`,
    scopes: ROLE_SCOPES[role],
  });
  return { accountId, userId, keyId };
}

function ctxFor(seeded: Seeded, actorId: string, scopeRole: Role = 'owner'): CommandContext {
  return {
    accountId: seeded.accountId,
    actor: { type: 'api_key', id: actorId },
    correlationId: 'setup_test',
    scopes: ROLE_SCOPES[scopeRole],
  };
}

type Issued = { api_key_id: string; api_key: string; prefix: string; expires_at?: string };

describe('apikey.setup_issue', () => {
  let db: Db;
  let seeded: Seeded;

  beforeEach(async () => {
    db = await createTestDb();
    seeded = await seed(db);
  });

  it('mints a 24h setup key with the creator role scopes minus apikeys:write', async () => {
    const issued = (await executeCommand(
      db, 'apikey.setup_issue', {}, ctxFor(seeded, seeded.keyId),
    )) as Issued;

    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, issued.api_key_id));
    expect(row?.kind).toBe('setup');
    expect(row?.scopes).not.toContain('apikeys:write');
    expect(row?.scopes).toEqual(ROLE_SCOPES.owner.filter((scope) => scope !== 'apikeys:write'));
    expect(row?.expiresAt?.getTime()).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
    expect(row?.expiresAt?.getTime()).toBeLessThan(Date.now() + 25 * 60 * 60 * 1000);
    expect(issued.api_key.startsWith('tmr_')).toBe(true);
    expect(issued.prefix).toBe(issued.api_key.slice(0, 12));
    expect(issued.expires_at).toBe(row?.expiresAt?.toISOString());
  });

  it('lists keys with kind and never the raw value', async () => {
    const issued = (await executeCommand(
      db, 'apikey.setup_issue', {}, ctxFor(seeded, seeded.keyId),
    )) as Issued;

    const listed = (await executeQuery(db, 'apikey.list', {}, ctxFor(seeded, seeded.keyId))) as {
      items: Record<string, unknown>[];
    };
    const setupRow = listed.items.find((item) => item.api_key_id === issued.api_key_id);
    expect(setupRow).toMatchObject({ kind: 'setup', prefix: issued.prefix });
    expect(JSON.stringify(listed)).not.toContain(issued.api_key);
  });

  it('refuses to mint from a setup key', async () => {
    const issued = (await executeCommand(
      db, 'apikey.setup_issue', {}, ctxFor(seeded, seeded.keyId),
    )) as Issued;

    await expect(executeCommand(
      db,
      'apikey.setup_issue',
      {},
      ctxFor(seeded, issued.api_key_id, 'agent'),
    )).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('apikey.exchange', () => {
  let db: Db;
  let seeded: Seeded;

  beforeEach(async () => {
    db = await createTestDb();
    seeded = await seed(db);
  });

  it('revokes the setup key and issues a permanent key in the same transaction', async () => {
    const setup = (await executeCommand(
      db, 'apikey.setup_issue', {}, ctxFor(seeded, seeded.keyId),
    )) as Issued;

    const exchanged = (await executeCommand(
      db,
      'apikey.exchange',
      { setup_key_id: setup.api_key_id },
      ctxFor(seeded, seeded.keyId),
    )) as Issued;

    const [oldRow] = await db.select().from(apiKeys).where(eq(apiKeys.id, setup.api_key_id));
    const [newRow] = await db.select().from(apiKeys).where(eq(apiKeys.id, exchanged.api_key_id));
    expect(oldRow?.revokedAt).not.toBeNull();
    expect(newRow?.kind).toBe('permanent');
    expect(newRow?.expiresAt).toBeNull();
    expect(newRow?.scopes).not.toContain('apikeys:write');
    expect(await authenticateApiKey(db, setup.api_key)).toBeNull();
    expect(await authenticateApiKey(db, exchanged.api_key)).not.toBeNull();

    const [state] = await db.select().from(setupState).where(eq(setupState.accountId, seeded.accountId));
    expect(state?.exchangedAt).not.toBeNull();
  });

  it('is single use: exchanging the same setup key twice fails', async () => {
    const setup = (await executeCommand(
      db, 'apikey.setup_issue', {}, ctxFor(seeded, seeded.keyId),
    )) as Issued;
    const human = ctxFor(seeded, seeded.keyId);
    await executeCommand(db, 'apikey.exchange', { setup_key_id: setup.api_key_id }, human);

    await expect(executeCommand(
      db,
      'apikey.exchange',
      { setup_key_id: setup.api_key_id },
      human,
    )).rejects.toMatchObject({ code: 'not_found' });

    const keys = await db.select().from(apiKeys).where(eq(apiKeys.accountId, seeded.accountId));
    expect(keys.filter((row) => row.kind === 'permanent' && row.revokedAt === null)).toHaveLength(2);
  });

  it('refuses a setup-key caller and a non-setup target', async () => {
    const setup = (await executeCommand(
      db, 'apikey.setup_issue', {}, ctxFor(seeded, seeded.keyId),
    )) as Issued;
    const human = ctxFor(seeded, seeded.keyId);

    await expect(executeCommand(
      db,
      'apikey.exchange',
      { setup_key_id: setup.api_key_id },
      ctxFor(seeded, setup.api_key_id, 'agent'),
    )).rejects.toMatchObject({ code: 'forbidden' });

    await expect(executeCommand(
      db,
      'apikey.exchange',
      { setup_key_id: seeded.keyId },
      human,
    )).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses a setup key from another account', async () => {
    const other = await seed(db);

    const otherSetup = (await executeCommand(
      db, 'apikey.setup_issue', {}, ctxFor(other, other.keyId),
    )) as Issued;

    const error = await executeCommand(
      db,
      'apikey.exchange',
      { setup_key_id: otherSetup.api_key_id },
      ctxFor(seeded, seeded.keyId),
    ).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: 'not_found' });
  });
});
