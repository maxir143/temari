import { authOtpRequestedV1 } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { accounts, memberships, outbox, users, webhookSubscriptions } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';

const systemCtx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test',
};

async function seedUser(db: Db, email: string): Promise<{ accountId: string; userId: string }> {
  const accountId = newId();
  const userId = newId();
  await db.insert(accounts).values({
    id: accountId,
    name: 'Test broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  });
  await db.insert(users).values({ id: userId, email });
  await db.insert(memberships).values({ accountId, userId, role: 'owner' });
  return { accountId, userId };
}

function accountContext(accountId: string, scopes: CommandContext['scopes']): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: newId() },
    correlationId: 'cmd_test',
    scopes,
  };
}

async function subscribe(db: Db, accountId: string, eventTypes: string[]): Promise<void> {
  await db.insert(webhookSubscriptions).values({
    id: newId(),
    accountId,
    url: 'https://hooks.example.com/otp',
    eventTypes,
    secretCiphertext: 'ciphertext',
    status: 'active',
    createdBy: 'test',
  });
}

async function otpEvents(db: Db) {
  return db.select().from(outbox).where(eq(outbox.type, 'temari.auth.otp_requested.v1'));
}

describe('OTP channel', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('defaults to the log channel and emits a system event for the worker mailer', async () => {
    const email = 'log.owner@example.com';
    const { accountId } = await seedUser(db, email);

    const result = await executeCommand(db, 'auth.otp_request', { email }, systemCtx);

    expect(result).toEqual({ ok: true });
    const events = await otpEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ accountId: null });
    expect(events[0]?.envelope.source).toBe('temari/system');
    expect(events[0]?.envelope.subject).toMatch(/^otp\//);
    const data = authOtpRequestedV1.data.parse(events[0]?.envelope.data);
    expect(data.email).toBe(email);
    expect(data.code).toMatch(/^[0-9]{6}$/);

    const me = await executeQuery(db, 'account.me', {}, accountContext(accountId, ['leads:read'])) as {
      account: { otp_channel: string };
    };
    expect(me.account.otp_channel).toBe('log');
  });

  it('emits one account-scoped event for a webhook channel with an active subscription', async () => {
    const email = 'webhook.owner@example.com';
    const { accountId } = await seedUser(db, email);
    const ctx = accountContext(accountId, ['connections:write']);

    await expect(executeCommand(db, 'account.otp_channel_set', { channel: 'webhook' }, ctx))
      .resolves.toEqual({ channel: 'webhook' });
    const me = await executeQuery(db, 'account.me', {}, accountContext(accountId, ['leads:read'])) as {
      account: { otp_channel: string };
    };
    expect(me.account.otp_channel).toBe('webhook');
    await subscribe(db, accountId, ['temari.auth.otp_requested.v1']);

    const result = await executeCommand(db, 'auth.otp_request', { email }, systemCtx);

    expect(result).toEqual({ ok: true });
    const events = await otpEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ accountId });
    expect(events[0]?.envelope.source).toBe(`temari/accounts/${accountId}`);
    expect(authOtpRequestedV1.data.parse(events[0]?.envelope.data)).toMatchObject({ email });
  });

  it('falls back to the log event when the webhook channel has no active subscription', async () => {
    const email = 'fallback.owner@example.com';
    const { accountId } = await seedUser(db, email);
    const ctx = accountContext(accountId, ['connections:write']);
    await executeCommand(db, 'account.otp_channel_set', { channel: 'webhook' }, ctx);
    await subscribe(db, accountId, ['temari.lead.ingested.v1']);

    const result = await executeCommand(db, 'auth.otp_request', { email }, systemCtx);

    expect(result).toEqual({ ok: true });
    const events = await otpEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ accountId: null });
    expect(events[0]?.envelope.source).toBe('temari/system');
  });

  it('logs an unknown email and returns the same response', async () => {
    const email = 'nobody@example.com';
    const result = await executeCommand(db, 'auth.otp_request', { email }, systemCtx);

    expect(result).toEqual({ ok: true });
    const events = await otpEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ accountId: null });
    expect(authOtpRequestedV1.data.parse(events[0]?.envelope.data).email).toBe(email);
  });

  it('forbids an agent-scoped key from setting the OTP channel', async () => {
    const { accountId } = await seedUser(db, 'agent.owner@example.com');
    const ctx = accountContext(accountId, ['leads:read', 'leads:write']);

    await expect(executeCommand(db, 'account.otp_channel_set', { channel: 'webhook' }, ctx))
      .rejects.toMatchObject({ code: 'forbidden' });
    const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(account?.otpChannel).toBe('log');
  });
});
