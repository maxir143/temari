import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { outbox } from '../db/schema.ts';
import { executeCommand } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'project_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

const fields = (name: string) => ({
  name,
  description: 'Torres residenciales',
  developer_name: 'Grupo Sol',
});

describe('project.upsert', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('creates without an id and emits temari.project.created.v1', async () => {
    const created = await executeCommand(db, 'project.upsert',
      fields('Torres del Sol'), context(accountA)) as {
      project_id: string; created: boolean; updated: boolean;
    };

    expect(created.created).toBe(true);
    expect(created.updated).toBe(false);

    const events = await db.select().from(outbox);
    const createdEvents = events.filter((row) => row.type === 'temari.project.created.v1');
    expect(createdEvents).toHaveLength(1);
    expect(createdEvents.map((row) => row.envelope.subject))
      .toEqual([`project/${created.project_id}`]);
    expect(createdEvents.map((row) => row.envelope.data))
      .toEqual([{ project_id: created.project_id }]);
  });

  it('updates provided fields and emits only the changed field names', async () => {
    const created = await executeCommand(db, 'project.upsert',
      fields('Torres del Sol'), context(accountA)) as { project_id: string };

    const updated = await executeCommand(db, 'project.upsert', {
      project_id: created.project_id,
      name: 'Torres del Sol',
      developer_name: 'Grupo Luna',
    }, context(accountA)) as { created: boolean; updated: boolean };
    expect(updated).toMatchObject({ created: false, updated: true });

    const events = await db.select().from(outbox);
    const updatedEvents = events.filter((row) => row.type === 'temari.project.updated.v1');
    expect(updatedEvents).toHaveLength(1);
    expect(updatedEvents.map((row) => row.envelope.data)).toEqual([{
      project_id: created.project_id,
      fields: ['developer_name'],
    }]);

    const row = await db.query.projects.findFirst();
    expect(row).toMatchObject({
      name: 'Torres del Sol', developerName: 'Grupo Luna',
      description: 'Torres residenciales',
    });
  });

  it('reports no change and emits no event on an identical update', async () => {
    const created = await executeCommand(db, 'project.upsert',
      fields('Torres del Sol'), context(accountA)) as { project_id: string };

    const replay = await executeCommand(db, 'project.upsert', {
      project_id: created.project_id,
      ...fields('Torres del Sol'),
    }, context(accountA)) as { created: boolean; updated: boolean };
    expect(replay).toMatchObject({ created: false, updated: false });

    const events = await db.select().from(outbox);
    expect(events.filter((row) => row.type === 'temari.project.updated.v1')).toEqual([]);
  });

  it('is not_found for a project of another account', async () => {
    const created = await executeCommand(db, 'project.upsert',
      fields('Torres del Sol'), context(accountA)) as { project_id: string };

    await expect(executeCommand(db, 'project.upsert', {
      project_id: created.project_id,
      name: 'Secuestrado',
    }, context(accountB))).rejects.toMatchObject({ code: 'not_found' });
  });
});
