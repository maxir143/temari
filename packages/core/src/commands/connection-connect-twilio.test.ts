import { executeCommand, type CommandContext } from '../index.ts';
import { schema, withAccount, type Handler } from '../testing.ts';;
import { decryptSecret } from '../secrets.ts';
import { createTestDb } from '../testing.ts';
import { describe, expect, it } from 'vitest';
import { createConnectionConnectTwilioHandler } from './connection-connect-twilio.ts';

const accountA = '018f0000-0000-7000-8000-00000000000a';
const accountB = '018f0000-0000-7000-8000-00000000000b';
const accountSid = 'AC00000000000000000000000000000000';
const authToken = 'twilio-auth-token-secret';
const secretsKey = 'a'.repeat(43) + '=';
const handlers = { 'connection.connect_twilio': createConnectionConnectTwilioHandler({ secretsKey }) };

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'key_test' },
    correlationId: 'cmd_test',
    scopes: ['connections:write'],
  };
}

const input = {
  name: 'Twilio MX',
  account_sid: accountSid,
  auth_token: authToken,
  whatsapp_from: '+528101925847',
  sms_from: '+528189201439',
};

async function setup() {
  const db = await createTestDb();
  await db.insert(schema.accounts).values([
    { id: accountA, name: 'A', country: 'MX', timezone: 'America/Mexico_City' },
    { id: accountB, name: 'B', country: 'MX', timezone: 'America/Mexico_City' },
  ]);
  return db;
}

function connect(db: Awaited<ReturnType<typeof setup>>, accountId: string, value: unknown = input) {
  return executeCommand(db, 'connection.connect_twilio', value, context(accountId), handlers) as Promise<{ connection_id: string }>;
}

describe('connection.connect_twilio', () => {
  it('upserts one subaccount per account and encrypts its credentials', async () => {
    const db = await setup();
    const first = await connect(db, accountA);
    const second = await connect(db, accountA, { ...input, name: 'Twilio MX 2' });

    expect(second.connection_id).toBe(first.connection_id);
    const rows = await db.select().from(schema.connections);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: first.connection_id,
      accountId: accountA,
      source: 'twilio',
      name: 'Twilio MX 2',
      externalRef: accountSid,
      status: 'active',
    });
    expect(rows[0]?.credentials).not.toContain(authToken);
    expect(JSON.parse(decryptSecret(rows[0]!.credentials!, secretsKey))).toEqual({
      auth_token: authToken,
      whatsapp_from: '+528101925847',
      sms_from: '+528189201439',
    });
  });

  it('refuses a subaccount owned by another account, including a conflicting race', async () => {
    const db = await setup();
    const linked = await connect(db, accountA);

    await expect(connect(db, accountB)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(withAccount(db, accountB, (tx) =>
      (handlers['connection.connect_twilio'] as Handler)(tx, input, context(accountB))))
      .rejects.toMatchObject({ code: 'forbidden' });

    const rows = await db.select().from(schema.connections);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: linked.connection_id, accountId: accountA });
  });

  it('requires a sender, a valid subaccount sid and an account', async () => {
    const db = await setup();
    await expect(connect(db, accountA, { ...input, whatsapp_from: undefined, sms_from: undefined }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(connect(db, accountA, { ...input, account_sid: 'AC123' }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(executeCommand(db, 'connection.connect_twilio', input, {
      accountId: null,
      actor: { type: 'system', id: 'test' },
      correlationId: 'cmd_test',
    }, handlers)).rejects.toMatchObject({ code: 'forbidden' });
    expect(await db.select().from(schema.connections)).toEqual([]);
  });
});
