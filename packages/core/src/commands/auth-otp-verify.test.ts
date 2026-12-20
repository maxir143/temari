import { authOtpRequestedV1 } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, outbox } from '../db/schema.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createTestDb } from '../testing.ts';

const systemCtx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};

async function signup(
  db: Db,
  email: string,
  account: Record<string, unknown>,
): Promise<{ account_id: string; created: boolean }> {
  await executeCommand(db, 'auth.otp_request', { email }, systemCtx);
  const events = await db.select().from(outbox)
    .where(eq(outbox.type, 'temari.auth.otp_requested.v1'));
  const code = events
    .map((row) => authOtpRequestedV1.data.parse(row.envelope.data))
    .findLast((data) => data.email === email)?.code;
  if (!code) throw new Error('no otp emitted');
  return await executeCommand(db, 'auth.otp_verify', {
    email,
    code,
    account,
  }, systemCtx) as { account_id: string; created: boolean };
}

describe('auth.otp_verify account ref and metadata', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('stores ref and metadata on the new account and emits the ref', async () => {
    const result = await signup(db, 'ref.owner@example.com', {
      name: 'Broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
      ref_source: 'host',
      ref_id: 'account-1',
      metadata: { plan: 'pro', drop: null },
    });

    const [account] = await db.select().from(accounts)
      .where(eq(accounts.id, result.account_id));
    expect(account).toMatchObject({
      refSource: 'host',
      refId: 'account-1',
      metadata: { plan: 'pro' },
    });
    const event = (await db.select().from(outbox))
      .find((row) => row.type === 'temari.account.created.v1');
    expect(event?.envelope.data).toMatchObject({
      account_id: result.account_id,
      ref_source: 'host',
      ref_id: 'account-1',
    });
  });

  it('rejects a ref already used by another account', async () => {
    await signup(db, 'first.owner@example.com', {
      name: 'Broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
      ref_source: 'host',
      ref_id: 'account-1',
    });

    await expect(signup(db, 'second.owner@example.com', {
      name: 'Other broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
      ref_source: 'host',
      ref_id: 'account-1',
    })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'account_ref_taken',
    });
    expect(await db.select().from(accounts)).toHaveLength(1);
  });
});
