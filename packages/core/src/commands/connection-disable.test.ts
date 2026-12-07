import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { newId } from '../ids.ts';
import { authenticateApiKey, sha256Hex } from '../identity.ts';
import { executeCommand, type CommandContext } from '../index.ts';
import { schema } from '../testing.ts';;
import { createTestDb } from '../testing.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';

function context(accountId: string, scopes: CommandContext['scopes'], actor: CommandContext['actor'] = {
  type: 'api_key', id: newId(),
}): CommandContext {
  return { accountId, actor, scopes, correlationId: 'cmd_test' };
}

const owner = context(accountA, ['connections:write']);

async function setup() {
  const db = await createTestDb();
  await db.insert(schema.accounts).values([
    { id: accountA, name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
    { id: accountB, name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  const [connection] = await db.insert(schema.connections).values({
    id: newId(),
    accountId: accountA,
    source: 'google_ads',
    name: 'Formulario',
    status: 'active',
  }).returning({ id: schema.connections.id });
  return { db, connectionId: connection!.id };
}

async function status(db: Awaited<ReturnType<typeof setup>>['db'], id: string) {
  const [row] = await db.select({ status: schema.connections.status })
    .from(schema.connections)
    .where(eq(schema.connections.id, id));
  return row?.status;
}

describe('connection.disable', () => {
  it('lets the owner disconnect an account connection and stays idempotent', async () => {
    const { db, connectionId } = await setup();

    expect(await executeCommand(db, 'connection.disable', { connection_id: connectionId }, owner))
      .toEqual({ disabled: true });
    expect(await status(db, connectionId)).toBe('disabled');
    expect(await executeCommand(db, 'connection.disable', { connection_id: connectionId }, owner))
      .toEqual({ disabled: false });
    expect(await status(db, connectionId)).toBe('disabled');
  });

  it('does not disable a credential replaced while the worker was polling', async () => {
    const { db, connectionId } = await setup();
    await db.update(schema.connections)
      .set({ credentials: 'cipher-old' })
      .where(eq(schema.connections.id, connectionId));
    const worker = context(accountA, [], { type: 'integration', id: 'easybroker_poller' });

    expect(await executeCommand(db, 'connection.disable', {
      connection_id: connectionId, expected_credentials: 'cipher-new',
    }, worker)).toEqual({ disabled: false });
    expect(await status(db, connectionId)).toBe('active');
    expect(await executeCommand(db, 'connection.disable', {
      connection_id: connectionId, expected_credentials: 'cipher-old',
    }, worker)).toEqual({ disabled: true });
  });

  it('reports not_found for another account without touching the connection', async () => {
    const { db, connectionId } = await setup();

    await expect(executeCommand(
      db,
      'connection.disable',
      { connection_id: connectionId },
      context(accountB, ['connections:write']),
    )).rejects.toMatchObject({ code: 'not_found' });
    expect(await status(db, connectionId)).toBe('active');
  });

  it('forbids an agent key whose role has no connections:write', async () => {
    const { db, connectionId } = await setup();
    const userId = newId();
    const rawKey = `tmr_test_${newId()}`;
    await db.insert(schema.users).values({ id: userId, email: 'agente@example.com' });
    await db.insert(schema.memberships).values({ accountId: accountA, userId, role: 'agent' });
    await db.insert(schema.apiKeys).values({
      id: newId(),
      accountId: accountA,
      createdByUserId: userId,
      name: 'Agent',
      prefix: rawKey.slice(0, 12),
      keyHash: sha256Hex(rawKey),
      scopes: ['connections:write', 'leads:read'],
    });
    const auth = await authenticateApiKey(db, rawKey);
    expect(auth?.scopes).not.toContain('connections:write');

    await expect(executeCommand(
      db,
      'connection.disable',
      { connection_id: connectionId },
      { accountId: accountA, actor: auth!.actor, scopes: auth!.scopes, correlationId: 'cmd_test' },
    )).rejects.toMatchObject({ code: 'forbidden' });
    expect(await status(db, connectionId)).toBe('active');
  });

  it('still lets the worker disable a mailbox with an integration actor', async () => {
    const { db, connectionId } = await setup();

    expect(await executeCommand(
      db,
      'connection.disable',
      { connection_id: connectionId },
      { accountId: accountA, actor: { type: 'integration', id: 'gmail_mailbox' }, correlationId: 'cmd_test' },
    )).toEqual({ disabled: true });
    expect(await status(db, connectionId)).toBe('disabled');
  });
});
