import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import { properties } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'project_query_test',
    scopes: ['properties:write', 'properties:read'],
  };
}

const project = (name: string) => ({ name, description: 'Proyecto', developer_name: 'Grupo Sol' });

describe('project queries', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('project.get counts the properties in the project', async () => {
    const created = await executeCommand(db, 'project.upsert',
      project('Torres del Sol'), context(accountA)) as { project_id: string };

    const empty = await executeQuery(db, 'project.get',
      { project_id: created.project_id }, context(accountA)) as { member_count: number; name: string };
    expect(empty).toMatchObject({
      name: 'Torres del Sol', description: 'Proyecto',
      developer_name: 'Grupo Sol', ref_source: null, ref_id: null, member_count: 0,
    });

    await db.insert(properties).values({
      id: newId(), accountId: accountA, projectId: created.project_id,
      kind: 'house', name: 'Casa modelo',
    });
    const filled = await executeQuery(db, 'project.get',
      { project_id: created.project_id }, context(accountA)) as { member_count: number };
    expect(filled.member_count).toBe(1);
  });

  it('project.get and project.list return refs and metadata only on request', async () => {
    const created = await executeCommand(db, 'project.upsert', {
      ...project('Torres del Sol'),
      ref_source: 'host',
      ref_id: 'project-1',
      metadata: { plan: 'pro' },
    }, context(accountA)) as { project_id: string };

    const plain = await executeQuery(db, 'project.get',
      { project_id: created.project_id }, context(accountA)) as Record<string, unknown>;
    expect(plain).toMatchObject({ ref_source: 'host', ref_id: 'project-1' });
    expect(plain).not.toHaveProperty('metadata');

    const withMetadata = await executeQuery(db, 'project.get', {
      project_id: created.project_id,
      include_metadata: true,
    }, context(accountA)) as { metadata?: Record<string, unknown> };
    expect(withMetadata.metadata).toEqual({ plan: 'pro' });

    const plainList = await executeQuery(db, 'project.list', {}, context(accountA)) as {
      items: Array<Record<string, unknown>>;
    };
    expect(plainList.items[0]).toMatchObject({ ref_source: 'host', ref_id: 'project-1' });
    expect(plainList.items[0]).not.toHaveProperty('metadata');

    const listWithMetadata = await executeQuery(db, 'project.list',
      { include_metadata: true }, context(accountA)) as {
        items: Array<{ metadata?: Record<string, unknown> }>;
      };
    expect(listWithMetadata.items[0]?.metadata).toEqual({ plan: 'pro' });
  });

  it('project.get is not_found across accounts', async () => {
    const created = await executeCommand(db, 'project.upsert',
      project('Torres del Sol'), context(accountA)) as { project_id: string };
    await expect(executeQuery(db, 'project.get',
      { project_id: created.project_id }, context(accountB))).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('project.list paginates by cursor like property.list', async () => {
    const first = await executeCommand(db, 'project.upsert',
      project('Primero'), context(accountA)) as { project_id: string };
    await new Promise((resolve) => setTimeout(resolve, 2));
    await executeCommand(db, 'project.upsert', project('Segundo'), context(accountA)) as {
      project_id: string;
    };

    const page1 = await executeQuery(db, 'project.list', { limit: 1 }, context(accountA)) as {
      items: Array<{ name: string }>; next_cursor: string | null;
    };
    expect(page1.items.map((row) => row.name)).toEqual(['Segundo']);
    expect(page1.next_cursor).not.toBeNull();

    const page2 = await executeQuery(db, 'project.list',
      { limit: 1, cursor: page1.next_cursor! }, context(accountA)) as {
      items: Array<{ name: string }>; next_cursor: string | null;
    };
    expect(page2.items.map((row) => row.name)).toEqual(['Primero']);
    expect(page2.next_cursor).toBeNull();

    await expect(executeQuery(db, 'project.get',
      { project_id: first.project_id }, context(accountA))).resolves.toMatchObject({
      name: 'Primero',
    });
  });

  it('project.list stays scoped to the account', async () => {
    await executeCommand(db, 'project.upsert', project('Mío'), context(accountA));
    const other = await executeCommand(db, 'project.upsert', project('Ajeno'), context(accountB));
    await new Promise((resolve) => setTimeout(resolve, 2));
    await executeCommand(db, 'project.upsert', {
      project_id: (other as { project_id: string }).project_id,
      name: 'Ajeno',
    }, context(accountB));

    const listed = await executeQuery(db, 'project.list', {}, context(accountA)) as {
      items: Array<{ name: string }>;
    };
    expect(listed.items.map((row) => row.name)).toEqual(['Mío']);
  });
});
