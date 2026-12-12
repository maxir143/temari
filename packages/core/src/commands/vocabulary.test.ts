import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, freshDb } from '../conversations/test-support.ts';
import { accountVocabulary } from '../db/schema.ts';
import { executeCommand } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'vocabulary_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

describe('vocabulary overrides', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('set stores one row per (locale, key) and reports an identical set as unchanged', async () => {
    const first = await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX',
      key: 'spec.bedrooms',
      label: 'Cuartos',
      plural: 'Cuartos',
      aliases: ['cuartitos'],
    }, context(accountA)) as { updated: boolean };
    expect(first.updated).toBe(true);

    const identical = await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX',
      key: 'spec.bedrooms',
      label: 'Cuartos',
      plural: 'Cuartos',
      aliases: ['cuartitos'],
    }, context(accountA)) as { updated: boolean };
    expect(identical.updated).toBe(false);

    const rows = await db.select().from(accountVocabulary);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      label: 'Cuartos', plural: 'Cuartos', aliases: ['cuartitos'],
    });
  });

  it('set replaces a previous override in place', async () => {
    await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'spec.bedrooms', label: 'Cuartos',
    }, context(accountA));
    const changed = await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'spec.bedrooms', label: 'Recámaras propias',
    }, context(accountA)) as { updated: boolean };

    expect(changed.updated).toBe(true);
    const rows = await db.select().from(accountVocabulary);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ label: 'Recámaras propias' });
  });

  it('rejects a label another key in the same domain and locale already holds', async () => {
    await expect(executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'kind.terrain', label: 'Casa',
    }, context(accountA))).rejects.toMatchObject({ message: 'label_conflict' });
  });

  it('rejects a reset whose restored base label another key has taken', async () => {
    await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'kind.house', label: 'Hogar',
    }, context(accountA));
    await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'kind.terrain', label: 'Casa',
    }, context(accountA));

    await expect(executeCommand(db, 'vocabulary.reset', {
      locale: 'es-MX', key: 'kind.house',
    }, context(accountA))).rejects.toMatchObject({ message: 'label_conflict' });
    expect(await db.select().from(accountVocabulary)).toHaveLength(2);
  });

  it('reset deletes the override and reports nothing to remove', async () => {
    await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'spec.bedrooms', label: 'Cuartos',
    }, context(accountA));

    const removed = await executeCommand(db, 'vocabulary.reset', {
      locale: 'es-MX', key: 'spec.bedrooms',
    }, context(accountA)) as { removed: boolean };
    expect(removed.removed).toBe(true);
    expect(await db.select().from(accountVocabulary)).toEqual([]);

    const again = await executeCommand(db, 'vocabulary.reset', {
      locale: 'es-MX', key: 'spec.bedrooms',
    }, context(accountA)) as { removed: boolean };
    expect(again.removed).toBe(false);
  });
});
