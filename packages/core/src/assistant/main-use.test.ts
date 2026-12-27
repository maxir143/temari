import { beforeEach, describe, expect, it } from 'vitest';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import type { CommandContext } from '../pipeline.ts';
import { mainUseOfAccount } from './main-use.ts';

function ctx(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'main_use_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

async function addHome(
  db: Db,
  accountId: string,
  input: { use: string | null; active?: boolean },
): Promise<void> {
  await executeCommand(db, 'property.upsert', {
    ref_source: 'csv',
    ref_id: `home-${newId()}`,
    kind: 'house',
    ...(input.use === null ? {} : { use: input.use }),
    name: 'Casa Lirio',
    active: input.active ?? true,
  }, ctx(accountId));
}

describe('mainUseOfAccount', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('gives the use most active homes have', async () => {
    await addHome(db, accountA, { use: 'residential' });
    await addHome(db, accountA, { use: 'commercial' });
    await addHome(db, accountA, { use: 'commercial' });
    expect(await mainUseOfAccount(db, accountA)).toBe('commercial');
  });

  it('ignores inactive homes and homes without a use', async () => {
    await addHome(db, accountA, { use: 'residential' });
    await addHome(db, accountA, { use: 'commercial', active: false });
    await addHome(db, accountA, { use: 'commercial', active: false });
    await addHome(db, accountA, { use: null });
    await addHome(db, accountA, { use: null });
    expect(await mainUseOfAccount(db, accountA)).toBe('residential');
  });

  it('gives none on a tie or with no homes', async () => {
    expect(await mainUseOfAccount(db, accountA)).toBeNull();
    await addHome(db, accountA, { use: 'residential' });
    await addHome(db, accountA, { use: 'commercial' });
    expect(await mainUseOfAccount(db, accountA)).toBeNull();
  });

  it('does not count another account homes', async () => {
    await addHome(db, accountA, { use: 'residential' });
    await addHome(db, accountB, { use: 'commercial' });
    await addHome(db, accountB, { use: 'commercial' });
    expect(await mainUseOfAccount(db, accountA)).toBe('residential');
  });
});
