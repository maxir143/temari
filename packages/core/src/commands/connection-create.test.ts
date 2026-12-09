import { describe, expect, it } from 'vitest';
import { accountA, apiKeyActor, freshDb } from '../conversations/test-support.ts';
import { connections } from '../db/schema.ts';
import { executeCommand } from '../index.ts';

describe('connection.create sources', () => {
  it.each(['api', 'csv'])('accepts a %s connection', async (source) => {
    const db = await freshDb();
    const created = await executeCommand(db, 'connection.create', {
      source,
      name: 'Ingesta',
    }, {
      accountId: accountA,
      actor: apiKeyActor,
      correlationId: 'connection_test',
      scopes: ['connections:write'],
    }) as { connection_id: string; secret: string };

    expect(created.secret.startsWith('tmrs_')).toBe(true);
    expect(await db.select().from(connections)).toHaveLength(1);
  });

  it('rejects every removed vendor source', async () => {
    const db = await freshDb();
    for (const source of ['easybroker', 'twilio', 'gmail', 'outlook', 'meta_lead_ads',
      'google_ads', 'simulated']) {
      await expect(executeCommand(db, 'connection.create', {
        source,
        name: 'Vendor',
      }, {
        accountId: accountA,
        actor: apiKeyActor,
        correlationId: 'connection_test',
        scopes: ['connections:write'],
      })).rejects.toMatchObject({ code: 'invalid_input' });
    }
    expect(await db.select().from(connections)).toEqual([]);
  });
});
