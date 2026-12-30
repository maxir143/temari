import { describe, expect, it } from 'vitest';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { calendars, connections, properties, propertyChanges } from './schema.ts';
import { withAccount, withSystem } from './scope.ts';
import { newId } from '../ids.ts';

describe('calendar and property change row level security', () => {
  it('hides a connection from another account and from the system scope', async () => {
    const db = await freshDb();
    await withAccount(db, accountA, async (tx) => {
      await tx.insert(connections).values({
        id: newId(), accountId: accountA, source: 'api', name: 'Formulario',
      });
      expect(await tx.select().from(connections)).toHaveLength(1);
    });

    await withAccount(db, accountB, async (tx) => {
      expect(await tx.select().from(connections)).toEqual([]);
    });
    await withSystem(db, async (tx) => {
      expect(await tx.select().from(connections)).toEqual([]);
    });
  });

  it('hides account A calendars and property changes from account B and blocks cross-tenant writes', async () => {
    const db = await freshDb();
    const propertyId = newId();
    await withAccount(db, accountA, async (tx) => {
      await tx.insert(calendars).values({
        id: newId(), accountId: accountA, name: 'fractional', timezone: 'Europe/Madrid',
      });
      await tx.insert(properties).values({
        id: propertyId, accountId: accountA, kind: 'house', name: 'Casa', active: true,
      });
      await tx.insert(propertyChanges).values({
        id: newId(), accountId: accountA, propertyId, field: 'price', oldValue: 100, newValue: 120,
      });
    });

    await withAccount(db, accountB, async (tx) => {
      expect(await tx.select().from(calendars)).toEqual([]);
      expect(await tx.select().from(propertyChanges)).toEqual([]);
    });
    await withSystem(db, async (tx) => {
      expect(await tx.select().from(calendars)).toEqual([]);
      expect(await tx.select().from(propertyChanges)).toEqual([]);
    });
    await expect(withAccount(db, accountB, (tx) => tx.insert(calendars).values({
      id: newId(), accountId: accountA, name: 'other', timezone: 'UTC',
    }))).rejects.toThrow();
    await expect(withAccount(db, accountB, (tx) => tx.insert(propertyChanges).values({
      id: newId(), accountId: accountA, propertyId, field: 'active', oldValue: false, newValue: true,
    }))).rejects.toThrow();
  });
});
