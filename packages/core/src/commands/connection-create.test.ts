import { describe, expect, it } from 'vitest';
import { accountA, apiKeyActor } from '../conversations/test-support.ts';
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
    }) as { connection_id: string };

    const row = await db.query.connections.findFirst({
      where: (fields, { eq }) => eq(fields.id, created.connection_id),
    });
    expect(row?.source).toBe('easybroker');
  });
});
