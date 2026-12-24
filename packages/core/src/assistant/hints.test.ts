import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { properties } from '../db/schema.ts';
import type { Db } from '../db/client.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import type { CommandContext } from '../pipeline.ts';
import { findMentionedHomes } from './hints.ts';

const eqId = (id: string) => eq(properties.id, id);

function ctx(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'hints_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

async function addHome(
  db: Db,
  accountId: string,
  input: {
    name: string;
    active?: boolean;
    neighborhood?: string;
    city?: string;
    parentId?: string;
  },
): Promise<string> {
  const ref = `home-${newId()}`;
  const result = await executeCommand(db, 'property.upsert', {
    ref_source: 'csv',
    ref_id: ref,
    kind: input.parentId === undefined ? 'house' : 'unit',
    use: 'residential',
    name: input.name,
    active: input.active ?? true,
    ...(input.parentId === undefined ? {} : { parent_id: input.parentId }),
    ...(input.neighborhood !== undefined || input.city !== undefined
      ? {
          location: {
            ...(input.neighborhood === undefined ? {} : { neighborhood: input.neighborhood }),
            ...(input.city === undefined ? {} : { city: input.city }),
          },
        }
      : {}),
  }, ctx(accountId)) as { property_id: string };
  return result.property_id;
}

describe('findMentionedHomes', () => {
  let db: Db;
  let homeA: string;
  let homeB: string;

  beforeEach(async () => {
    db = await freshDb();
    homeA = await addHome(db, accountA, {
      name: 'Casa Roble', neighborhood: 'Polanco', city: 'Ciudad de México',
    });
    homeB = await addHome(db, accountA, {
      name: 'Torre Pino', neighborhood: 'Condesa', city: 'Ciudad de México',
    });
  });

  it('prefers a name match over a place match inside the same text', async () => {
    const result = await findMentionedHomes(
      db, accountA, ['Me interesa Casa Roble en Polanco'],
    );
    expect(result).toEqual({
      found_by: 'name',
      homes: [{ id: homeA, name: 'Casa Roble', place: 'Polanco, Ciudad de México' }],
    });
  });

  it('the newer text wins, even when an older one has a name match', async () => {
    const result = await findMentionedHomes(db, accountA, [
      'Estoy viendo la zona Condesa',
      'Me interesa Casa Roble',
    ]);
    expect(result.found_by).toBe('place');
    expect(result.homes.map((home) => home.id)).toEqual([homeB]);
  });

  it('matches accents and case on whole folded words', async () => {
    const accented = await addHome(db, accountA, {
      name: 'Casa Árbol',
      neighborhood: 'Juárez',
      city: 'Guadalajara',
    });
    const byName = await findMentionedHomes(db, accountA, ['quiero CASA ARBOL']);
    expect(byName.found_by).toBe('name');
    expect(byName.homes.map((home) => home.id)).toEqual([accented]);
    const byPlace = await findMentionedHomes(db, accountA, ['en la colonia juarez']);
    expect(byPlace.found_by).toBe('place');
    expect(byPlace.homes.map((home) => home.id)).toEqual([accented]);
  });

  it('never matches inside a longer word', async () => {
    const longer = await addHome(db, accountA, {
      name: 'Casa Robledo', neighborhood: 'Roma', city: 'Puebla',
    });
    const byName = await findMentionedHomes(db, accountA, ['casarrobles']);
    expect(byName.found_by).toBe('none');
    const byPlace = await findMentionedHomes(db, accountA, ['polancolandia']);
    expect(byPlace.found_by).toBe('none');
    expect(longer).toBeTruthy();
  });

  it('a neighborhood beats a city in the same text', async () => {
    const result = await findMentionedHomes(db, accountA, ['algo en Condesa, Ciudad de México']);
    expect(result.found_by).toBe('place');
    expect(result.homes.map((home) => home.id)).toEqual([homeB]);
  });

  it('ignores names and places under three letters', async () => {
    await addHome(db, accountA, { name: 'La', city: 'Pi' });
    const result = await findMentionedHomes(db, accountA, ['en pi']);
    expect(result.found_by).toBe('none');
  });

  it('never returns an inactive home or another account home', async () => {
    const inactive = await addHome(db, accountA, {
      name: 'Casa Roble', active: false, neighborhood: 'Polanco',
    });
    const foreign = await addHome(db, accountB, {
      name: 'Casa Roble', neighborhood: 'Polanco',
    });
    const result = await findMentionedHomes(db, accountA, ['Casa Roble en Polanco']);
    expect(result.homes.map((home) => home.id)).toEqual([homeA]);
    expect(result.homes.map((home) => home.id)).not.toContain(inactive);
    expect(result.homes.map((home) => home.id)).not.toContain(foreign);
  });

  it('uses the effective place inherited from the parent without leaking a private address', async () => {
    const parentId = (await executeCommand(db, 'property.upsert', {
      ref_source: 'csv',
      ref_id: `parent-${newId()}`,
      kind: 'development',
      use: 'residential',
      name: 'Desarrollo Norte',
      active: false,
      location: {
        neighborhood: 'Santa Fe',
        city: 'Ciudad de México',
        address: 'Calle Privada 123',
        address_private: true,
      },
    }, ctx(accountA)) as { property_id: string }).property_id;
    const unit = await addHome(db, accountA, {
      name: 'Unidad Norte 4', parentId,
    });
    const result = await findMentionedHomes(db, accountA, ['me interesa unidad norte 4']);
    expect(result.found_by).toBe('name');
    expect(result.homes).toEqual([{
      id: unit, name: 'Unidad Norte 4', place: 'Santa Fe, Ciudad de México',
    }]);
    const byPlace = await findMentionedHomes(db, accountA, ['en santa fe']);
    expect(byPlace.found_by).toBe('place');
    expect(byPlace.homes.map((home) => home.id)).toEqual([unit]);
  });

  it('returns none with the first active homes in property.search order', async () => {
    const old = await addHome(db, accountA, { name: 'Casa Vieja' });
    const middle = await addHome(db, accountA, { name: 'Casa Media' });
    const fresh = await addHome(db, accountA, { name: 'Casa Nueva' });
    const inactive = await addHome(db, accountA, { name: 'Casa Inactiva', active: false });
    await db.update(properties).set({ updatedAt: new Date('2026-01-01T00:00:00Z') })
      .where(eqId(old));
    await db.update(properties).set({ updatedAt: new Date('2026-01-02T00:00:00Z') })
      .where(eqId(middle));
    await db.update(properties).set({ updatedAt: new Date('2026-01-03T00:00:00Z') })
      .where(eqId(fresh));
    await db.update(properties).set({ updatedAt: new Date('2026-01-04T00:00:00Z') })
      .where(eqId(homeA));
    await db.update(properties).set({ updatedAt: new Date('2026-01-05T00:00:00Z') })
      .where(eqId(homeB));
    await db.update(properties).set({ updatedAt: new Date('2026-01-06T00:00:00Z') })
      .where(eqId(inactive));

    const result = await findMentionedHomes(db, accountA, ['una consulta sin nombres'], 3);
    expect(result.found_by).toBe('none');
    expect(result.homes.map((home) => home.id)).toEqual([homeB, homeA, fresh]);
    const defaultLimit = await findMentionedHomes(db, accountA, ['sin coincidencias']);
    expect(defaultLimit.homes).toHaveLength(3);
  });
});
