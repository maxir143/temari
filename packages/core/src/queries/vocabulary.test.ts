import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'vocabulary_query_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

const entries = (result: { entries: Array<{ key: string }> }) =>
  Object.fromEntries(result.entries.map((entry) => [entry.key, entry]));

describe('vocabulary.get', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('returns every catalog key with base entries', async () => {
    const result = await executeQuery(db, 'vocabulary.get',
      { locale: 'es-MX' }, context(accountA)) as {
      locale: string;
      entries: Array<{ key: string; label: string; plural: string | null; aliases: string[]; overridden: boolean }>;
    };

    expect(result.locale).toBe('es-MX');
    const byKey = entries(result);
    expect(byKey['spec.bedrooms']).toEqual({
      key: 'spec.bedrooms', label: 'recámaras', plural: null,
      aliases: ['habitaciones', 'cuartos'], overridden: false,
    });
    // the complete key list, no account row needed for any of them
    expect(result.entries.every((entry) => entry.overridden === false)).toBe(true);
    expect(new Set(result.entries.map((entry) => entry.key)).size).toBe(result.entries.length);
  });

  it('an override replaces label and aliases whole, and reset restores the base', async () => {
    await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'spec.bedrooms',
      label: 'Cuartos', plural: 'Cuartos', aliases: ['cuartitos'],
    }, context(accountA));

    const overridden = await executeQuery(db, 'vocabulary.get',
      { locale: 'es-MX' }, context(accountA)) as {
      entries: Array<{ key: string; label: string; plural: string | null; aliases: string[]; overridden: boolean }>;
    };
    expect(entries(overridden)['spec.bedrooms']).toEqual({
      key: 'spec.bedrooms', label: 'Cuartos', plural: 'Cuartos',
      aliases: ['cuartitos'], overridden: true,
    });

    await executeCommand(db, 'vocabulary.reset',
      { locale: 'es-MX', key: 'spec.bedrooms' }, context(accountA));
    const restored = await executeQuery(db, 'vocabulary.get',
      { locale: 'es-MX' }, context(accountA)) as {
      entries: Array<{ key: string; label: string; plural: string | null; aliases: string[]; overridden: boolean }>;
    };
    expect(entries(restored)['spec.bedrooms']).toEqual({
      key: 'spec.bedrooms', label: 'recámaras', plural: null,
      aliases: ['habitaciones', 'cuartos'], overridden: false,
    });
  });

  it('overrides of one account are invisible to another', async () => {
    await executeCommand(db, 'vocabulary.set', {
      locale: 'es-MX', key: 'spec.bedrooms', label: 'Cuartos',
    }, context(accountA));

    const other = await executeQuery(db, 'vocabulary.get',
      { locale: 'es-MX' }, context(accountB)) as {
      entries: Array<{ key: string; label: string; plural: string | null; aliases: string[]; overridden: boolean }>;
    };
    expect(entries(other)['spec.bedrooms']).toEqual({
      key: 'spec.bedrooms', label: 'recámaras', plural: null,
      aliases: ['habitaciones', 'cuartos'], overridden: false,
    });
  });
});
