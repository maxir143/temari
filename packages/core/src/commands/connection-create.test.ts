import { describe, expect, it } from 'vitest';
import { accountA, apiKeyActor, freshDb } from '../conversations/test-support.ts';
import { connections } from '../db/schema.ts';
import { executeCommand } from '../index.ts';

describe('connection.create sources', () => {
  it('accepts an EasyBroker connection', async () => {
    const { freshDb } = await import('../conversations/test-support.ts');
    const db = await freshDb();
    const created = await executeCommand(db, 'connection.create', {
      source: 'easybroker',
      name: 'EasyBroker',
    }, {
      accountId: accountA,
      actor: apiKeyActor,
      correlationId: 'connection_test',
      scopes: ['connections:write'],
    });
  });

  it('reuses the existing active simulated connection on a second create', async () => {
    const db = await freshDb();
    const create = () => executeCommand(db, 'connection.create', {
      source: 'simulated',
      name: 'Canal simulado',
    }, {
      accountId: accountA,
      actor: apiKeyActor,
      correlationId: 'connection_test',
      scopes: ['connections:write'],
    }) as Promise<{ connection_id: string; secret: string }>;

    const first = await create();
    const second = await create();

    expect(second.connection_id).toBe(first.connection_id);
    expect(await db.select().from(connections)).toHaveLength(1);
  });
});
