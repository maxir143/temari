import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { properties, propertyOperations } from '../db/schema.ts';
import type { Db } from '../db/client.ts';
import { newId } from '../ids.ts';
import { executeCommand } from '../pipeline.ts';
import type { CommandContext } from '../pipeline.ts';
import { findMentionedHomes, findNamedHomes } from './hints.ts';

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

  const setUpdated = (id: string, iso: string) =>
    db.update(properties).set({ updatedAt: new Date(iso) }).where(eqId(id));
  const setUse = (id: string, use: string | null) =>
    db.update(properties).set({ use }).where(eqId(id));

  it('returns none with homes only when offices were updated last', async () => {
    const third = await addHome(db, accountA, { name: 'Casa Tercera', city: 'Puebla' });
    await setUpdated(homeB, '2026-01-03T00:00:00Z');
    await setUpdated(homeA, '2026-01-02T00:00:00Z');
    await setUpdated(third, '2026-01-01T00:00:00Z');
    for (const [name, day] of [['Oficina Uno', 4], ['Oficina Dos', 5], ['Oficina Tres', 6]] as const) {
      const office = await addHome(db, accountA, { name, city: 'Ciudad de México' });
      await setUse(office, 'commercial');
      await setUpdated(office, `2026-01-0${day}T00:00:00Z`);
    }

    const result = await findMentionedHomes(db, accountA, ['quiero informes']);
    expect(result.found_by).toBe('none');
    expect(result.homes.map((home) => home.id)).toEqual([homeB, homeA, third]);
  });

  it('returns offices when only offices exist', async () => {
    await setUse(homeA, 'commercial');
    await setUse(homeB, 'commercial');

    const result = await findMentionedHomes(db, accountA, ['quiero informes']);
    expect(result.found_by).toBe('none');
    expect(result.homes.map((home) => home.id).sort()).toEqual([homeA, homeB].sort());
  });

  it('takes one home per city first, then the newer homes of a city', async () => {
    const newer = await addHome(db, accountA, { name: 'Casa Nueva Uno', city: 'Ciudad de México' });
    const newest = await addHome(db, accountA, { name: 'Casa Nueva Dos', city: 'Ciudad de México' });
    const guadalajara = await addHome(db, accountA, { name: 'Casa Gdl', city: 'Guadalajara' });
    const puebla = await addHome(db, accountA, { name: 'Casa Pue', city: 'Puebla' });
    const monterrey = await addHome(db, accountA, { name: 'Casa Mty', city: 'Monterrey' });
    await setUpdated(newest, '2026-02-05T00:00:00Z');
    await setUpdated(newer, '2026-02-04T00:00:00Z');
    await setUpdated(homeB, '2026-02-03T00:00:00Z');
    await setUpdated(homeA, '2026-02-02T00:00:00Z');
    await setUpdated(guadalajara, '2026-01-03T00:00:00Z');
    await setUpdated(puebla, '2026-01-02T00:00:00Z');
    await setUpdated(monterrey, '2026-01-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes']);
    expect(result.found_by).toBe('none');
    expect(result.homes.map((home) => home.id)).toEqual([newest, guadalajara, puebla]);
  });

  it('never repeats a name and place in the fill, even with a bigger limit', async () => {
    const dupOne = await addHome(db, accountA, { name: 'Casa Dup', neighborhood: 'Roma', city: 'Ciudad de México' });
    const dupTwo = await addHome(db, accountA, { name: 'Casa Dup', neighborhood: 'Roma', city: 'Ciudad de México' });
    await setUpdated(dupTwo, '2026-03-02T00:00:00Z');
    await setUpdated(dupOne, '2026-03-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['sin coincidencias'], 4);
    expect(result.homes).toHaveLength(3);
    const keys = result.homes.map((home) => `${home.name}|${home.place}`);
    expect(new Set(keys).size).toBe(3);
  });

  it('ranks a home with no use between residential and commercial', async () => {
    await db.update(properties).set({ active: false }).where(eqId(homeA));
    await db.update(properties).set({ active: false }).where(eqId(homeB));
    const residential = await addHome(db, accountA, { name: 'Casa Puebla', city: 'Puebla' });
    const noUse = await addHome(db, accountA, { name: 'Casa Monterrey', city: 'Monterrey' });
    const commercial = await addHome(db, accountA, { name: 'Local Guadalajara', city: 'Guadalajara' });
    await setUse(noUse, null);
    await setUse(commercial, 'commercial');
    await setUpdated(commercial, '2026-04-03T00:00:00Z');
    await setUpdated(noUse, '2026-04-02T00:00:00Z');
    await setUpdated(residential, '2026-04-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 2);
    expect(result.found_by).toBe('none');
    expect(result.homes.map((home) => home.id)).toEqual([residential, noUse]);
  });

  it('keeps a picked office behind every picked home', async () => {
    const office = await addHome(db, accountA, { name: 'Oficina Sur', city: 'Puebla' });
    await setUse(office, 'commercial');
    await setUpdated(office, '2026-07-03T00:00:00Z');
    await setUpdated(homeB, '2026-07-02T00:00:00Z');
    await setUpdated(homeA, '2026-07-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes']);
    expect(result.homes.map((home) => home.id)).toEqual([homeB, homeA, office]);
  });

  const setCurrency = (id: string, currency: string) =>
    db.insert(propertyOperations).values({
      id: newId(), accountId: accountA, propertyId: id, type: 'sale',
      price: '1000000', priceOnRequest: false, currency,
    });

  it('lists homes in the account currency first, although others are newer', async () => {
    const foreign = await addHome(db, accountA, { name: 'Casa Miami', city: 'Miami' });
    await setCurrency(foreign, 'USD');
    await setCurrency(homeB, 'USD');
    await setCurrency(homeA, 'MXN');
    await setUpdated(foreign, '2026-05-03T00:00:00Z');
    await setUpdated(homeB, '2026-05-02T00:00:00Z');
    await setUpdated(homeA, '2026-05-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 3, 'MXN');
    expect(result.found_by).toBe('none');
    expect(result.homes.map((home) => home.id)).toEqual([homeA, foreign, homeB]);
  });

  it('returns foreign-currency homes when none is in the account currency', async () => {
    await setCurrency(homeA, 'USD');
    await setCurrency(homeB, 'USD');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 3, 'MXN');
    expect(result.found_by).toBe('none');
    expect(result.homes.map((home) => home.id).sort()).toEqual([homeA, homeB].sort());
  });

  it('keeps an office in the account currency after a home in another currency', async () => {
    const office = await addHome(db, accountA, { name: 'Oficina Centro', city: 'Puebla' });
    await setUse(office, 'commercial');
    await setCurrency(office, 'MXN');
    await setCurrency(homeA, 'USD');
    await setCurrency(homeB, 'USD');
    await setUpdated(office, '2026-06-03T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 3, 'MXN');
    expect(result.homes.map((home) => home.id)[2]).toBe(office);
  });
  it('ranks the main use first when offices are most of the account', async () => {
    await setUse(homeA, 'commercial');
    await setUse(homeB, 'commercial');
    const bodega = await addHome(db, accountA, { name: 'Bodega Norte', city: 'Puebla' });
    await setUse(bodega, 'commercial');
    const local = await addHome(db, accountA, { name: 'Local Centro', city: 'Guadalajara' });
    await setUse(local, 'commercial');
    const casaSur = await addHome(db, accountA, { name: 'Casa Sur', city: 'Querétaro' });
    await setUpdated(casaSur, '2026-08-05T00:00:00Z');
    await setUpdated(bodega, '2026-08-04T00:00:00Z');
    await setUpdated(local, '2026-08-03T00:00:00Z');
    await setUpdated(homeB, '2026-08-02T00:00:00Z');
    await setUpdated(homeA, '2026-08-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 3);
    expect(result.homes.map((home) => home.id)).toEqual([bodega, local, homeB]);
  });

  it('keeps the account currency first among main-use homes', async () => {
    await setUse(homeA, 'commercial');
    await setUse(homeB, 'commercial');
    const bodega = await addHome(db, accountA, { name: 'Bodega Norte', city: 'Puebla' });
    await setUse(bodega, 'commercial');
    const local = await addHome(db, accountA, { name: 'Local Centro', city: 'Guadalajara' });
    await setUse(local, 'commercial');
    await setCurrency(bodega, 'USD');
    await setCurrency(local, 'MXN');
    await setCurrency(homeB, 'MXN');
    await setUpdated(bodega, '2026-08-04T00:00:00Z');
    await setUpdated(local, '2026-08-03T00:00:00Z');
    await setUpdated(homeB, '2026-08-02T00:00:00Z');
    await setUpdated(homeA, '2026-08-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 3, 'MXN');
    expect(result.homes.map((home) => home.id)).toEqual([local, homeB, bodega]);
  });

  it('keeps residential first on a tie, whatever the currency', async () => {
    await setUse(homeB, 'commercial');
    await setCurrency(homeA, 'USD');
    await setCurrency(homeB, 'MXN');
    await setUpdated(homeB, '2026-08-02T00:00:00Z');
    await setUpdated(homeA, '2026-08-01T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 3, 'MXN');
    expect(result.homes.map((home) => home.id)).toEqual([homeA, homeB]);
  });

  it('does not count inactive homes toward the main use', async () => {
    const local = await addHome(db, accountA, { name: 'Local Sur', city: 'Puebla' });
    await setUse(local, 'commercial');
    for (const name of ['Local Cerrado Uno', 'Local Cerrado Dos', 'Local Cerrado Tres']) {
      const closed = await addHome(db, accountA, { name, active: false, city: 'Monterrey' });
      await setUse(closed, 'commercial');
      await setUpdated(closed, '2026-09-10T00:00:00Z');
    }
    await setUpdated(homeB, '2026-09-02T00:00:00Z');
    await setUpdated(homeA, '2026-09-01T00:00:00Z');
    await setUpdated(local, '2026-08-30T00:00:00Z');

    const result = await findMentionedHomes(db, accountA, ['quiero informes'], 3);
    expect(result.homes.map((home) => home.id)).toEqual([homeB, homeA, local]);
  });

  it('a one-word place right after a determiner is a common noun, not the place', async () => {
    const lista = await addHome(db, accountA, { name: 'Depto Sereno', neighborhood: 'Lista', city: 'Toluca' });
    expect((await findMentionedHomes(db, accountA, ['¿me das una lista de las unidades?'])).found_by).toBe('none');
    expect((await findMentionedHomes(db, accountA, ['show me another lista of homes'])).found_by).toBe('none');
    expect((await findMentionedHomes(db, accountA, ['en Lista'])).homes.map((home) => home.id)).toEqual([lista]);
    expect((await findMentionedHomes(db, accountA, ['a, Lista, b'])).homes.map((home) => home.id)).toEqual([lista]);
    expect((await findMentionedHomes(db, accountA, ['la Lista'])).homes.map((home) => home.id)).toEqual([lista]);
    expect((await findMentionedHomes(db, accountA, ['Lista'])).homes.map((home) => home.id)).toEqual([lista]);
    expect((await findMentionedHomes(db, accountA, ['una lista de unidades y en Lista']))
      .homes.map((home) => home.id)).toEqual([lista]);
  });

  it('hints the unit-number home the lead just named, not an older home', async () => {
    const unit = await addHome(db, accountA, { name: '1204', neighborhood: 'Polanco', city: 'Ciudad de México' });
    const result = await findMentionedHomes(db, accountA, ['Quiero la 1204', 'Me interesa Casa Roble']);
    expect(result).toMatchObject({ found_by: 'name', homes: [{ id: unit }] });
  });
});

describe('findNamedHomes', () => {
  let db: Db;
  let roble: string;
  let robleAlta: string;
  let other: string;

  beforeEach(async () => {
    db = await freshDb();
    roble = await addHome(db, accountA, {
      name: 'Casa Roble', neighborhood: 'Polanco', city: 'Ciudad de México',
    });
    robleAlta = await addHome(db, accountA, {
      name: 'Casa Roble Alta', neighborhood: 'Condesa', city: 'Ciudad de México',
    });
    other = await addHome(db, accountA, {
      name: 'Torre Pino', neighborhood: 'Roma Norte', city: 'Ciudad de México',
    });
  });

  it('refuses a target the newest naming text does not name, listing the homes it names', async () => {
    const named = await findNamedHomes(db, accountA, ['Roma Norte', 'Me interesa Casa Roble'], other);
    expect(named.map((home) => home.id)).toEqual([roble]);
  });

  it('allows the target the newest naming text names, and places never refuse', async () => {
    expect(await findNamedHomes(db, accountA, ['Me interesa Casa Roble'], roble)).toEqual([]);
    expect(await findNamedHomes(db, accountA, ['Algo en Polanco'], other)).toEqual([]);
  });

  it('counts only the longer name when the shorter one sits solely inside it', async () => {
    const named = await findNamedHomes(db, accountA, ['Quiero Casa Roble Alta'], other);
    expect(named.map((home) => home.name)).toEqual(['Casa Roble Alta']);
  });

  it('counts both names when the shorter one also appears on its own', async () => {
    const named = await findNamedHomes(db, accountA, ['Casa Roble Alta o Casa Roble'], other);
    expect(named.map((home) => home.name).sort()).toEqual(['Casa Roble', 'Casa Roble Alta']);
  });

  it('counts a unit number of four digits as a strong name', async () => {
    const unit = await addHome(db, accountA, { name: '1204', neighborhood: 'Polanco', city: 'Ciudad de México' });
    const named = await findNamedHomes(db, accountA, ['Quiero la 1204'], other);
    expect(named.map((home) => home.id)).toEqual([unit]);
  });

  it('counts a two-character name only when the text is just that name', async () => {
    const weak = await addHome(db, accountA, { name: 'A2', neighborhood: 'Polanco', city: 'Ciudad de México' });
    expect((await findNamedHomes(db, accountA, ['A2'], other)).map((home) => home.id)).toEqual([weak]);
    expect(await findNamedHomes(db, accountA, ['Quiero A2 el sábado', 'Me interesa Casa Roble'], roble))
      .toEqual([]);
  });

  it('refuses a weak target named in a text that names a strong home too', async () => {
    const weak = await addHome(db, accountA, { name: 'A2', neighborhood: 'Polanco', city: 'Ciudad de México' });
    expect((await findNamedHomes(db, accountA, ['Quiero ver Casa Roble, no la A2'], weak)).map((home) => home.id))
      .toEqual([roble]);
    expect((await findNamedHomes(db, accountA, ['I want to see Casa Roble, not A2'], weak)).map((home) => home.id))
      .toEqual([roble]);
  });

  it('allows a weak target when the newest text that names a home names only it', async () => {
    const weak = await addHome(db, accountA, { name: 'A2', neighborhood: 'Polanco', city: 'Ciudad de México' });
    expect(await findNamedHomes(db, accountA, ['Mejor la A2 el viernes', 'Me interesa Casa Roble'], weak)).toEqual([]);
  });

  it('refuses a weak target in a text that asks which home when a strong home is named too', async () => {
    const weak = await addHome(db, accountA, { name: 'A2', neighborhood: 'Polanco', city: 'Ciudad de México' });
    expect((await findNamedHomes(db, accountA, ['No Casa Roble, mejor la A2'], weak)).map((home) => home.id))
      .toEqual([roble]);
  });

  it('does not let a price with the digits of a short unit name count as that home', async () => {
    await addHome(db, accountA, { name: '412', neighborhood: 'Polanco', city: 'Ciudad de México' });
    const named = await findNamedHomes(db, accountA, ['Pagó $2,412 de anticipo', 'Me interesa Casa Roble'], other);
    expect(named.map((home) => home.id)).toEqual([roble]);
  });
});

describe('findMentionedHomes ordinal marks', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it.each([
    ['Sunset Loft 2º B', 'Could we visit sunset loft 2.º B on Friday?'],
    ['Edificio Sur 3ºB', 'Me interesa Edificio Sur 3.ºB, gracias'],
    ['Piso 3º 2ª', 'Quiero ver el Piso 3.º 2.ª'],
  ])('the home "%s" is named by "%s"', async (name, text) => {
    const home = await addHome(db, accountA, { name, neighborhood: 'Polanco', city: 'Ciudad de México' });
    const result = await findMentionedHomes(db, accountA, [text]);
    expect(result.found_by).toBe('name');
    expect(result.homes.map((item) => item.id)).toEqual([home]);
  });
});
