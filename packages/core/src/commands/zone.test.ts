import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { outbox } from '../db/schema.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(
  accountId: string,
  scopes: CommandContext['scopes'] = ['properties:write', 'properties:read'],
): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'zone_test',
    scopes,
  };
}

type UpsertOut = { zone_id: string; created: boolean; updated: boolean };
type ListOut = {
  items: Array<{
    id: string; name: string; aliases: string[];
    members: Array<Record<string, string>>;
    ref_source: string | null; ref_id: string | null;
    metadata?: Record<string, unknown>;
    active_properties: number;
  }>;
  next_cursor: string | null;
};

describe('zone commands', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('creates an alias zone and a group zone with no outbox events', async () => {
    const alias = await executeCommand(db, 'zone.upsert', {
      name: 'CDMX',
      aliases: ['Ciudad de México'],
      members: [{ city: 'Ciudad de México' }],
      metadata: { keep: 1, drop: null },
    }, context(accountA)) as UpsertOut;
    expect(alias).toMatchObject({ created: true, updated: false });

    const group = await executeCommand(db, 'zone.upsert', {
      name: 'Zona Norte',
      aliases: ['norte'],
      members: [
        { state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco' },
        { neighborhood: 'Roma Norte' },
      ],
    }, context(accountA)) as UpsertOut;
    expect(group.created).toBe(true);

    expect(await db.select().from(outbox)).toEqual([]);

    const listed = await executeQuery(db, 'zone.list', {
      include_metadata: true,
    }, context(accountA)) as ListOut;
    expect(listed.items.map((zone) => zone.name)).toEqual(['CDMX', 'Zona Norte']);
    expect(listed.items[0]).toMatchObject({
      id: alias.zone_id,
      aliases: ['Ciudad de México'],
      members: [{ city: 'Ciudad de México' }],
      metadata: { keep: 1 },
      active_properties: 0,
    });
    expect(listed.items[1]?.members).toEqual([
      { state: 'Ciudad de México', city: 'Ciudad de México', neighborhood: 'Polanco' },
      { neighborhood: 'Roma Norte' },
    ]);
  });

  it('replaces aliases and members fully and keeps omitted fields', async () => {
    const created = await executeCommand(db, 'zone.upsert', {
      name: 'Poniente',
      aliases: ['zona poniente'],
      members: [{ neighborhood: 'Santa Fe' }],
      metadata: { plan: 'pro' },
    }, context(accountA)) as UpsertOut;

    const renamed = await executeCommand(db, 'zone.upsert', {
      zone_id: created.zone_id,
      name: 'Bosque Poniente',
    }, context(accountA)) as UpsertOut;
    expect(renamed).toMatchObject({ created: false, updated: true });

    const replaced = await executeCommand(db, 'zone.upsert', {
      zone_id: created.zone_id,
      aliases: ['poniente', 'oeste'],
      members: [{ neighborhood: 'Santa Fe' }, { city: 'Toluca' }],
    }, context(accountA)) as UpsertOut;
    expect(replaced.updated).toBe(true);

    const replay = await executeCommand(db, 'zone.upsert', {
      zone_id: created.zone_id,
      name: 'Bosque Poniente',
      aliases: ['poniente', 'oeste'],
      members: [{ neighborhood: 'Santa Fe' }, { city: 'Toluca' }],
    }, context(accountA)) as UpsertOut;
    expect(replay.updated).toBe(false);

    const plain = await executeQuery(db, 'zone.list', {}, context(accountA)) as ListOut;
    expect(plain.items[0]).toMatchObject({
      name: 'Bosque Poniente', aliases: ['poniente', 'oeste'],
      members: [{ neighborhood: 'Santa Fe' }, { city: 'Toluca' }],
    });
    expect(plain.items[0]).not.toHaveProperty('metadata');
  });

  it('refuses folded name and alias duplicates across zones and inside one input', async () => {
    await executeCommand(db, 'zone.upsert', {
      name: 'Polanco',
      aliases: ['Roma'],
      members: [{ neighborhood: 'Polanco' }],
    }, context(accountA));

    for (const input of [
      { name: 'polancó', members: [{ neighborhood: 'Polanco' }] },
      { name: 'Otro', aliases: ['POLANCO'], members: [{ neighborhood: 'Polanco' }] },
      { name: 'Otro', aliases: ['otro'], members: [{ neighborhood: 'Polanco' }] },
      { name: 'Otro', aliases: ['Roma'], members: [{ neighborhood: 'Polanco' }] },
      { name: 'Norte', aliases: ['Sur', ' sur '], members: [{ neighborhood: 'Polanco' }] },
    ]) {
      await expect(executeCommand(db, 'zone.upsert', input, context(accountA)))
        .rejects.toMatchObject({ code: 'invalid_input', message: 'zone_name_taken' });
    }

    const second = await executeCommand(db, 'zone.upsert', {
      name: 'Sur',
      members: [{ neighborhood: 'Coyoacán' }],
    }, context(accountA)) as UpsertOut;
    await expect(executeCommand(db, 'zone.upsert', {
      zone_id: second.zone_id,
      name: 'Roma',
    }, context(accountA))).rejects.toMatchObject({
      code: 'invalid_input', message: 'zone_name_taken',
    });

    // uniqueness is per account
    const other = await executeCommand(db, 'zone.upsert', {
      name: 'Polanco',
      members: [{ neighborhood: 'Polanco' }],
    }, context(accountB)) as UpsertOut;
    expect(other.created).toBe(true);
  });

  it('requires name and members on create and validates members strictly', async () => {
    for (const input of [
      { members: [{ city: 'Querétaro' }] },
      { name: 'Sin miembros' },
      { name: 'Vacío', members: [] },
      { name: 'Sin llaves', members: [{}] },
      { name: 'Llave extra', members: [{ state: 'Jalisco', country: 'MX' }] },
      { name: 'Largo', members: [{ city: 'x'.repeat(121) }] },
      { name: 'Alias', aliases: Array.from({ length: 21 }, (_, i) => `a${i}`), members: [{ city: 'Querétaro' }] },
      { name: 'x'.repeat(81), members: [{ city: 'Querétaro' }] },
    ]) {
      await expect(executeCommand(db, 'zone.upsert', input, context(accountA)))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
  });

  it('resolves updates by ref, refuses a ref mismatch and deletes by id or ref', async () => {
    const first = await executeCommand(db, 'zone.upsert', {
      name: 'Norte',
      ref_source: 'host', ref_id: 'zone-1',
      members: [{ state: 'Jalisco' }],
    }, context(accountA)) as UpsertOut;
    const replay = await executeCommand(db, 'zone.upsert', {
      name: 'Norte actualizado',
      ref_source: 'host', ref_id: 'zone-1',
    }, context(accountA)) as UpsertOut;
    expect(replay).toMatchObject({ zone_id: first.zone_id, created: false, updated: true });

    const second = await executeCommand(db, 'zone.upsert', {
      name: 'Sur',
      ref_source: 'host', ref_id: 'zone-2',
      members: [{ state: 'Jalisco' }],
    }, context(accountA)) as UpsertOut;
    await expect(executeCommand(db, 'zone.upsert', {
      zone_id: second.zone_id,
      ref_source: 'host', ref_id: 'zone-1',
      name: 'Choque',
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input', message: 'zone_ref_mismatch' });
    await expect(executeCommand(db, 'zone.upsert', {
      zone_id: first.zone_id,
      ref_source: 'host', ref_id: 'zone-2',
      name: 'Choque',
    }, context(accountA))).rejects.toMatchObject({ code: 'invalid_input', message: 'zone_ref_mismatch' });

    await executeCommand(db, 'zone.delete', {
      ref_source: 'host', ref_id: 'zone-1',
    }, context(accountA));
    await executeCommand(db, 'zone.delete', { zone_id: second.zone_id }, context(accountA));
    const listed = await executeQuery(db, 'zone.list', {}, context(accountA)) as ListOut;
    expect(listed.items).toEqual([]);
    await expect(executeCommand(db, 'zone.delete', { zone_id: second.zone_id }, context(accountA)))
      .rejects.toMatchObject({ code: 'not_found', message: 'zone_not_found' });
  });

  it('isolates zones by account and enforces scopes', async () => {
    const created = await executeCommand(db, 'zone.upsert', {
      name: 'Propia', members: [{ city: 'Querétaro' }],
    }, context(accountA)) as UpsertOut;

    await expect(executeCommand(db, 'zone.upsert', {
      zone_id: created.zone_id, name: 'Ajena',
    }, context(accountB))).rejects.toMatchObject({ code: 'not_found', message: 'zone_not_found' });
    await expect(executeCommand(db, 'zone.delete', {
      zone_id: created.zone_id,
    }, context(accountB))).rejects.toMatchObject({ code: 'not_found', message: 'zone_not_found' });

    const otherList = await executeQuery(db, 'zone.list', {}, context(accountB)) as ListOut;
    expect(otherList.items).toEqual([]);
    const ownList = await executeQuery(db, 'zone.list', {}, context(accountA)) as ListOut;
    expect(ownList.items.map((zone) => zone.name)).toEqual(['Propia']);

    const readOnly = context(accountA, ['properties:read']);
    await expect(executeCommand(db, 'zone.upsert', {
      name: 'Sin permiso', members: [{ city: 'Querétaro' }],
    }, readOnly)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeCommand(db, 'zone.delete', {
      zone_id: created.zone_id,
    }, readOnly)).rejects.toMatchObject({ code: 'forbidden' });

    const noRead = context(accountA, ['leads:read']);
    await expect(executeQuery(db, 'zone.list', {}, noRead))
      .rejects.toMatchObject({ code: 'forbidden' });
  });
});
