import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { accountA, apiKeyActor, freshDb } from '../conversations/test-support.ts';
import { connections } from '../db/schema.ts';
import { createDefaultHandlers, executeCommand } from '../index.ts';
import { decryptSecret, decodeSecretsKey } from '../testing.ts';

const secretsKey = decodeSecretsKey(`${'a'.repeat(43)}=`);
const ctx = {
  accountId: accountA,
  actor: apiKeyActor,
  correlationId: 'easybroker_link_test',
  scopes: ['connections:write' as const],
};

describe('connection.link_easybroker', () => {
  it('keeps one encrypted key per account and replaces it on relink', async () => {
    const db = await freshDb();
    const handlers = createDefaultHandlers({ secretsKey });
    const link = (api_key: string) => executeCommand(
      db, 'connection.link_easybroker', { api_key, name: 'Inmobiliaria' }, ctx, handlers,
    ) as Promise<{ connection_id: string }>;

    const first = await link('first-key');
    await db.update(connections)
      .set({ status: 'disabled', cursor: 'stale-watermark', leaseOwner: 'old-worker' })
      .where(eq(connections.id, first.connection_id));
    const second = await link('second-key');
    const rows = await db.select().from(connections);

    expect(second.connection_id).toBe(first.connection_id);
    expect(rows).toHaveLength(1);
    expect(decryptSecret(rows[0]!.credentials!, secretsKey)).toContain('second-key');
    expect(decryptSecret(rows[0]!.credentials!, secretsKey)).not.toContain('first-key');
    expect(rows[0]).toMatchObject({
      status: 'active', cursor: null, leaseOwner: null, leasedUntil: null,
    });
  });

  it('refuses a key without connections:write', async () => {
    const db = await freshDb();
    await expect(executeCommand(db, 'connection.link_easybroker', {
      api_key: 'secret',
    }, { ...ctx, scopes: ['leads:read'] })).rejects.toThrow('Forbidden');
  });
});
