import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb, seedLead } from '../conversations/test-support.ts';
import { outbox, properties } from '../db/schema.ts';
import { executeCommand, executeQuery } from '../index.ts';
import { newId } from '../ids.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'metadata_test',
    scopes: ['leads:write', 'leads:read', 'properties:write', 'properties:read'],
  };
}

describe('metadata', () => {
  let db: Db;
  let leadId: string;

  beforeEach(async () => {
    db = await freshDb();
    ({ leadId } = await seedLead(db));
  });

  it('patches metadata by shallow merge with null deleting a key', async () => {
    const first = await executeCommand(db, 'metadata.set', {
      entity: 'lead', id: leadId, metadata: { a: 1, keep: true },
    }, context(accountA));
    expect(first).toEqual({ id: leadId, metadata: { a: 1, keep: true } });

    const second = await executeCommand(db, 'metadata.set', {
      entity: 'lead', id: leadId, metadata: { a: null, b: 2 },
    }, context(accountA));
    expect(second).toEqual({ id: leadId, metadata: { keep: true, b: 2 } });

    const got = await executeQuery(db, 'metadata.get', {
      entity: 'lead', id: leadId,
    }, context(accountA));
    expect(got).toEqual({ id: leadId, metadata: { keep: true, b: 2 } });
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('rejects a merged result over 16 KB and keeps the stored value', async () => {
    const stored = { a: 'x'.repeat(10000) };
    await executeCommand(db, 'metadata.set', {
      entity: 'lead', id: leadId, metadata: stored,
    }, context(accountA));

    await expect(executeCommand(db, 'metadata.set', {
      entity: 'lead', id: leadId, metadata: { b: 'y'.repeat(10000) },
    }, context(accountA))).rejects.toMatchObject({
      code: 'invalid_input', message: 'metadata exceeds 16 KB',
    });

    expect(await executeQuery(db, 'metadata.get', {
      entity: 'lead', id: leadId,
    }, context(accountA))).toEqual({ id: leadId, metadata: stored });
  });

  it('is not_found for another account lead on set and get', async () => {
    await expect(executeCommand(db, 'metadata.set', {
      entity: 'lead', id: leadId, metadata: { a: 1 },
    }, context(accountB))).rejects.toMatchObject({ code: 'not_found' });

    await expect(executeQuery(db, 'metadata.get', {
      entity: 'lead', id: leadId,
    }, context(accountB))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('gets metadata for lead, project and account', async () => {
    await executeCommand(db, 'metadata.set', {
      entity: 'lead', id: leadId, metadata: { kind: 'lead' },
    }, context(accountA));

    const created = await executeCommand(db, 'project.upsert', {
      name: 'Torres del Sol', description: 'Proyecto', developer_name: 'Grupo Sol',
    }, context(accountA)) as { project_id: string };
    await executeCommand(db, 'metadata.set', {
      entity: 'project', id: created.project_id, metadata: { kind: 'project' },
    }, context(accountA));

    await executeCommand(db, 'metadata.set', {
      entity: 'account', id: accountA, metadata: { kind: 'account' },
    }, context(accountA));

    await expect(executeQuery(db, 'metadata.get', {
      entity: 'lead', id: leadId,
    }, context(accountA))).resolves.toEqual({ id: leadId, metadata: { kind: 'lead' } });
    await expect(executeQuery(db, 'metadata.get', {
      entity: 'project', id: created.project_id,
    }, context(accountA))).resolves.toEqual({
      id: created.project_id, metadata: { kind: 'project' },
    });
    await expect(executeQuery(db, 'metadata.get', {
      entity: 'account', id: accountA,
    }, context(accountA))).resolves.toEqual({ id: accountA, metadata: { kind: 'account' } });

    await expect(executeCommand(db, 'metadata.set', {
      entity: 'account', id: accountB, metadata: { kind: 'other' },
    }, context(accountA))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('patches the existing properties.metadata column', async () => {
    const propertyId = newId();
    await db.insert(properties).values({
      id: propertyId,
      accountId: accountA,
      kind: 'house',
      name: 'Casa modelo',
      metadata: {},
    });
    await executeCommand(db, 'metadata.set', {
      entity: 'property', id: propertyId, metadata: { host: { id: 'p-1' } },
    }, context(accountA));
    await expect(executeQuery(db, 'metadata.get', {
      entity: 'property', id: propertyId,
    }, context(accountA))).resolves.toEqual({
      id: propertyId, metadata: { host: { id: 'p-1' } },
    });
  });
});
