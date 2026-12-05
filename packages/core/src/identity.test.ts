import { readFile } from 'node:fs/promises';
import { apikeyIssue, authOtpRequestedV1, EventEnvelope, Scope } from '@temari/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from './db/client.ts';
import { accounts, apiKeys, memberships, oauthNonces, otpCodes, outbox, users } from './db/schema.ts';
import { CommandError } from './errors.ts';
import { newId } from './ids.ts';
import {
  apiKeyCanConnect,
  authenticateApiKey,
  consumeOAuthNonce,
  createOtpHasher,
  hashesMatch,
} from './identity.ts';
import { executeCommand, type CommandContext } from './pipeline.ts';
import { createTestDb } from './testing.ts';

const otpHash = createOtpHasher(Buffer.alloc(32, 7));

const systemCtx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};

type VerifyOutput = { api_key: string; account_id: string; user_id: string; created: boolean };
type IssueOutput = { api_key_id: string; api_key: string; prefix: string };

async function requestOtp(db: Db, email: string): Promise<void> {
  await executeCommand(db, 'auth.otp_request', { email }, systemCtx);
}

async function latestOtp(db: Db): Promise<{ id: string; email: string; code: string; expires_at: string }> {
  const [row] = await db
    .select()
    .from(otpCodes)
    .orderBy(desc(otpCodes.createdAt), desc(otpCodes.id))
    .limit(1);
  const events = await db
    .select()
    .from(outbox)
    .where(eq(outbox.type, 'temari.auth.otp_requested.v1'));

  for (const event of events) {
    const data = authOtpRequestedV1.data.parse(event.envelope.data);
    const id = EventEnvelope.parse(event.envelope).subject.slice('otp/'.length);
    if (id === row?.id && otpHash(id, data.code) === row.codeHash) return { ...data, id };
  }
  throw new Error('OTP event not found');
}

async function verifyOtp(
  db: Db,
  input: Record<string, unknown>,
): Promise<VerifyOutput> {
  return (await executeCommand(db, 'auth.otp_verify', input, systemCtx)) as VerifyOutput;
}

async function signup(db: Db, email: string): Promise<VerifyOutput> {
  await executeCommand(db, 'waitlist.join', { email }, systemCtx);
  await requestOtp(db, email);
  const otp = await latestOtp(db);
  return verifyOtp(db, {
    email,
    code: otp.code,
    account: { name: 'Effertz - Gutmann', country: 'MX', timezone: 'America/Mexico_City' },
  });
}

function errorCode(error: unknown): string | undefined {
  return error instanceof CommandError ? error.code : undefined;
}

describe('identity', () => {
  it('backfills property scopes on existing owner and admin keys', async () => {
    const migration = await readFile(
      new URL('../drizzle/0038_api_key_property_scopes.sql', import.meta.url),
      'utf8',
    );
    expect(migration).toContain("ARRAY['properties:write']::text[]");
    expect(migration).toContain("ARRAY['properties:read']::text[]");
    expect(migration).toContain("m.role IN ('owner', 'admin')");
  });

  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('signs up a new user, returns a working key and emits both events', async () => {
    const email = 'kevin60@hotmail.com';
    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    await requestOtp(db, email);
    const otp = await latestOtp(db);
    expect(otp.email).toBe(email);
    expect(otp.code).toMatch(/^[0-9]{6}$/);

    const result = await verifyOtp(db, {
      email,
      code: otp.code,
      account: { name: 'Effertz - Gutmann', country: 'MX', timezone: 'America/Mexico_City' },
    });

    expect(result.created).toBe(true);
    expect(result.account_id).toEqual(expect.any(String));
    expect(result.user_id).toEqual(expect.any(String));
    expect(result.api_key.startsWith('tmr_')).toBe(true);

    const auth = await authenticateApiKey(db, result.api_key);
    expect(auth).toMatchObject({
      accountId: result.account_id,
      actor: { type: 'api_key', id: expect.any(String) },
    });
    expect(auth?.scopes).toEqual([
      'leads:write',
      'leads:read',
      'properties:write',
      'properties:read',
      'connections:write',
      'apikeys:write',
      'webhooks:write',
    ]);

    const events = await db.select().from(outbox);
    expect(events).toHaveLength(2);
    const otpEvent = events.find((row) => row.type === 'temari.auth.otp_requested.v1');
    const accountEvent = events.find((row) => row.type === 'temari.account.created.v1');
    expect(otpEvent?.accountId).toBeNull();
    expect(EventEnvelope.parse(otpEvent?.envelope).subject).toMatch(/^otp\//);
    expect(accountEvent?.accountId).toBe(result.account_id);
    expect(accountEvent?.envelope.data).toMatchObject({
      account_id: result.account_id,
      name: 'Effertz - Gutmann',
      country: 'MX',
    });

    const [codeRow] = await db.select().from(otpCodes);
    expect(codeRow?.consumedAt).toBeInstanceOf(Date);
    const [keyRow] = await db.select().from(apiKeys);
    expect(keyRow?.prefix).toBe(result.api_key.slice(0, 12));
    expect(keyRow?.keyHash).not.toBe(result.api_key);
    expect(keyRow?.createdByUserId).toBe(result.user_id);
    const [membership] = await db.select().from(memberships);
    expect(membership).toMatchObject({ accountId: result.account_id, userId: result.user_id, role: 'owner' });
  });

  it('persists five wrong attempts and rejects the right code afterwards', async () => {
    const email = 'lola.hilll78@hotmail.com';
    await requestOtp(db, email);
    const otp = await latestOtp(db);
    const wrong = otp.code === '000000' ? '111111' : '000000';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const error = await verifyOtp(db, { email, code: wrong }).catch((cause: unknown) => cause);
      expect(errorCode(error)).toBe('invalid_code');
    }

    const [row] = await db.select().from(otpCodes);
    expect(row?.attempts).toBe(5);
    expect(row?.consumedAt).toBeNull();

    const error = await verifyOtp(db, { email, code: otp.code }).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('invalid_code');
    expect(await db.select().from(users)).toEqual([]);
  });

  it('issues a different key for the same account on a second verification', async () => {
    const email = 'quinn.paucek@gmail.com';
    const first = await signup(db, email);

    await requestOtp(db, email);
    const otp = await latestOtp(db);
    const second = await verifyOtp(db, { email, code: otp.code });

    expect(second.created).toBe(false);
    expect(second.account_id).toBe(first.account_id);
    expect(second.user_id).toBe(first.user_id);
    expect(second.api_key).not.toBe(first.api_key);
    expect((await authenticateApiKey(db, second.api_key))?.accountId).toBe(first.account_id);
    expect(await db.select().from(accounts)).toHaveLength(1);
  });

  it('does not create a fourth code within ten minutes', async () => {
    const email = 'tyrell.walker19@gmail.com';
    for (let request = 0; request < 3; request += 1) {
      await requestOtp(db, email);
    }
    expect(await db.select().from(otpCodes)).toHaveLength(3);
    expect(await db.select().from(outbox)).toHaveLength(3);

    const result = await executeCommand(db, 'auth.otp_request', { email }, systemCtx);
    expect(result).toEqual({ ok: true });
    expect(await db.select().from(otpCodes)).toHaveLength(3);
    expect(await db.select().from(outbox)).toHaveLength(3);
  });

  it('requires account details when a new user verifies', async () => {
    const email = 'winfield70@gmail.com';
    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    await requestOtp(db, email);
    const otp = await latestOtp(db);

    const error = await verifyOtp(db, { email, code: otp.code }).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('account_required');
    expect(await db.select().from(users)).toEqual([]);
    expect(await db.select().from(accounts)).toEqual([]);
    const [row] = await db.select().from(otpCodes);
    expect(row?.consumedAt).toBeNull();
  });

  it('enforces key scopes, revocation and the creator role', async () => {
    const first = await signup(db, 'jody_rowe@yahoo.com');
    const auth = await authenticateApiKey(db, first.api_key);
    expect(auth).not.toBeNull();
    const ownerCtx: CommandContext = {
      accountId: first.account_id,
      actor: auth!.actor,
      correlationId: 'cmd_test_correlation',
      scopes: auth!.scopes,
    };

    const limitedCtx: CommandContext = { ...ownerCtx, scopes: ['leads:read'] };
    const noScopeError = await executeCommand(
      db,
      'apikey.issue',
      { name: 'Agent key', scopes: ['leads:read'] },
      limitedCtx,
    ).catch((cause: unknown) => cause);
    expect(errorCode(noScopeError)).toBe('forbidden');

    const partialCtx: CommandContext = { ...ownerCtx, scopes: ['apikeys:write', 'leads:read'] };
    const extraScopeError = await executeCommand(
      db,
      'apikey.issue',
      { name: 'Agent key', scopes: ['connections:write'] },
      partialCtx,
    ).catch((cause: unknown) => cause);
    expect(errorCode(extraScopeError)).toBe('forbidden');

    const issued = (await executeCommand(
      db,
      'apikey.issue',
      { name: 'Automation', scopes: ['leads:read', 'connections:write'] },
      ownerCtx,
    )) as IssueOutput;
    expect(issued.prefix).toBe(issued.api_key.slice(0, 12));
    expect(await authenticateApiKey(db, issued.api_key)).toMatchObject({
      accountId: first.account_id,
      scopes: ['leads:read', 'connections:write'],
    });

    const agentKey = (await executeCommand(
      db,
      'apikey.issue',
      { name: 'Agent', scopes: ['leads:read', 'connections:write', 'apikeys:write'] },
      ownerCtx,
    )) as IssueOutput;
    await db
      .update(memberships)
      .set({ role: 'agent' })
      .where(
        and(
          eq(memberships.accountId, first.account_id),
          eq(memberships.userId, first.user_id),
        ),
      );
    const agentAuth = await authenticateApiKey(db, agentKey.api_key);
    expect(agentAuth?.scopes).toEqual(['leads:read']);
    expect(agentAuth?.scopes).not.toContain('apikeys:write');

    expect(
      await executeCommand(db, 'apikey.revoke', { api_key_id: issued.api_key_id }, ownerCtx),
    ).toEqual({ revoked: true });
    expect(await authenticateApiKey(db, issued.api_key)).toBeNull();
  });

  it('consumes an OAuth nonce once and prunes expired nonces', async () => {
    const now = Date.now();
    const expiresAt = now + 60_000;

    expect(await consumeOAuthNonce(db, 'fresh', expiresAt)).toBe(true);
    expect(await consumeOAuthNonce(db, 'fresh', expiresAt)).toBe(false);
    await db.insert(oauthNonces).values({ nonce: 'expired', expiresAt: new Date(now - 60_000) });
    expect(await consumeOAuthNonce(db, 'new', expiresAt)).toBe(true);

    const nonces = (await db.select().from(oauthNonces)).map((row) => row.nonce).sort();
    expect(nonces).toEqual(['fresh', 'new']);
  });

  it('grants a nonce to only one of two concurrent consumers', async () => {
    const expiresAt = Date.now() + 60_000;

    const results = await Promise.all([
      consumeOAuthNonce(db, 'race', expiresAt),
      consumeOAuthNonce(db, 'race', expiresAt),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(oauthNonces)).toHaveLength(1);
  });

  it('apiKeyCanConnect applies the authentication lookup to account, role and revocation', async () => {
    const signed = await signup(db, 'selma.waelchi@yahoo.com');
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.createdByUserId, signed.user_id));
    expect(key).toBeDefined();
    expect(await apiKeyCanConnect(db, key!.id, signed.account_id)).toBe(true);
    expect(await apiKeyCanConnect(db, key!.id, newId())).toBe(false);
    expect(await apiKeyCanConnect(db, newId(), signed.account_id)).toBe(false);

    const auth = await authenticateApiKey(db, signed.api_key);
    const ctx: CommandContext = {
      accountId: signed.account_id,
      actor: auth!.actor,
      correlationId: 'cmd_test_correlation',
      scopes: auth!.scopes,
    };
    const readonly = (await executeCommand(
      db, 'apikey.issue', { name: 'Readonly', scopes: ['leads:read'] }, ctx,
    )) as IssueOutput;
    expect(await apiKeyCanConnect(db, readonly.api_key_id, signed.account_id)).toBe(false);

    const toRevoke = (await executeCommand(
      db, 'apikey.issue', { name: 'Revoked', scopes: ['connections:write'] }, ctx,
    )) as IssueOutput;
    await executeCommand(db, 'apikey.revoke', { api_key_id: toRevoke.api_key_id }, ctx);
    expect(await apiKeyCanConnect(db, toRevoke.api_key_id, signed.account_id)).toBe(false);

    await db.delete(memberships).where(and(
      eq(memberships.accountId, signed.account_id),
      eq(memberships.userId, signed.user_id),
    ));
    expect(await apiKeyCanConnect(db, key!.id, signed.account_id)).toBe(false);
    expect(await authenticateApiKey(db, signed.api_key)).toBeNull();
  });

  it('rejects an older code once a newer one exists', async () => {
    const email = 'Eden.Lehner@gmail.com';
    const account = { name: 'Wuckert - Murphy', country: 'MX' as const, timezone: 'America/Mexico_City' };
    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    await requestOtp(db, email);
    const older = await latestOtp(db);
    await requestOtp(db, email);
    const newer = await latestOtp(db);
    const oldCode = older.code === newer.code ? (newer.code === '000000' ? '111111' : '000000') : older.code;

    const rejected = await verifyOtp(db, { email, code: oldCode, account }).catch((cause: unknown) => cause);
    expect(errorCode(rejected)).toBe('invalid_code');
    expect(await db.select().from(users)).toEqual([]);

    const verified = await verifyOtp(db, { email, code: newer.code, account });
    expect(verified.created).toBe(true);
    const [newerRow] = await db.select().from(otpCodes).where(eq(otpCodes.id, newer.id));
    expect(newerRow?.consumedAt).toBeInstanceOf(Date);
  });

  it('locks an email after ten wrong attempts across codes in an hour', async () => {
    const email = 'Charity_Murray-Nienow62@hotmail.com';
    const account = { name: 'Wuckert - Murphy', country: 'MX' as const, timezone: 'America/Mexico_City' };
    const codes: { id: string; code: string }[] = [];
    for (let request = 0; request < 3; request += 1) {
      await requestOtp(db, email);
      const { id, code } = await latestOtp(db);
      codes.push({ id, code });
    }
    const wrongFor = (code: string): string => (code === '000000' ? '111111' : '000000');
    const wrongAttempt = async (code: string): Promise<void> => {
      const error = await verifyOtp(db, { email, code: wrongFor(code) }).catch((cause: unknown) => cause);
      expect(errorCode(error)).toBe('invalid_code');
    };

    for (let attempt = 0; attempt < 5; attempt += 1) await wrongAttempt(codes[2]!.code);
    await db
      .update(otpCodes)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(otpCodes.id, codes[2]!.id));
    for (let attempt = 0; attempt < 5; attempt += 1) await wrongAttempt(codes[1]!.code);
    await db
      .update(otpCodes)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(otpCodes.id, codes[1]!.id));

    const locked = await verifyOtp(db, { email, code: codes[0]!.code, account }).catch((cause: unknown) => cause);
    expect(errorCode(locked)).toBe('invalid_code');
    expect(await db.select().from(users)).toEqual([]);
    const oldest = await db.select().from(otpCodes).where(eq(otpCodes.id, codes[0]!.id));
    expect(oldest[0]?.attempts).toBe(0);
  });

  it('forbids issuing scopes beyond the creator role with stale ctx scopes', async () => {
    const email = 'Rachel.Stamm@gmail.com';
    const first = await signup(db, email);
    const auth = await authenticateApiKey(db, first.api_key);
    const ctx: CommandContext = {
      accountId: first.account_id,
      actor: auth!.actor,
      correlationId: 'cmd_test_correlation',
      scopes: auth!.scopes,
    };
    await db
      .update(memberships)
      .set({ role: 'agent' })
      .where(and(eq(memberships.accountId, first.account_id), eq(memberships.userId, first.user_id)));

    const error = await executeCommand(
      db,
      'apikey.issue',
      { name: 'Escalated key', scopes: ['apikeys:write'] },
      ctx,
    ).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('forbidden');

    const issued = (await executeCommand(
      db,
      'apikey.issue',
      { name: 'Reader key', scopes: ['leads:read'] },
      ctx,
    )) as IssueOutput;
    expect((await authenticateApiKey(db, issued.api_key))?.scopes).toEqual(['leads:read']);
  });

  it('refuses to revoke another account key', async () => {
    const first = await signup(db, 'kevin60@hotmail.com');
    const second = await signup(db, 'lola.hilll78@hotmail.com');
    const auth = await authenticateApiKey(db, first.api_key);
    const ctx: CommandContext = {
      accountId: first.account_id,
      actor: auth!.actor,
      correlationId: 'cmd_test_correlation',
      scopes: auth!.scopes,
    };
    const [key] = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.accountId, second.account_id));

    const error = await executeCommand(
      db,
      'apikey.revoke',
      { api_key_id: key!.id },
      ctx,
    ).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('forbidden');
    expect((await authenticateApiKey(db, second.api_key))?.actor.id).toEqual(expect.any(String));
  });

  it('rejects expired codes and refuses to reuse a consumed code', async () => {
    const email = 'Eleanor.Labadie@hotmail.com';
    const account = { name: 'Wuckert - Murphy', country: 'MX' as const, timezone: 'America/Mexico_City' };
    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    await requestOtp(db, email);
    const otp = await latestOtp(db);

    await db.update(otpCodes).set({ expiresAt: new Date(Date.now() - 60_000) });
    const expired = await verifyOtp(db, { email, code: otp.code, account }).catch((cause: unknown) => cause);
    expect(errorCode(expired)).toBe('invalid_code');
    expect(await db.select().from(users)).toEqual([]);
    expect(await db.select().from(accounts)).toEqual([]);

    await db.update(otpCodes).set({ expiresAt: new Date(Date.now() + 60_000) });
    const verified = await verifyOtp(db, { email, code: otp.code, account });
    expect(verified.created).toBe(true);

    const reused = await verifyOtp(db, { email, code: otp.code }).catch((cause: unknown) => cause);
    expect(errorCode(reused)).toBe('invalid_code');
    expect(await db.select().from(apiKeys)).toHaveLength(1);
  });

  it('returns the same responses for known and unknown emails', async () => {
    const known = 'Cheryl_Bartoletti58@yahoo.com';
    const unknown = 'Hulda0@hotmail.com';
    await signup(db, known);

    const knownRequest = await executeCommand(db, 'auth.otp_request', { email: known }, systemCtx);
    const unknownRequest = await executeCommand(db, 'auth.otp_request', { email: unknown }, systemCtx);
    expect(knownRequest).toEqual({ ok: true });
    expect(unknownRequest).toEqual({ ok: true });

    const events = await db
      .select()
      .from(outbox)
      .where(eq(outbox.type, 'temari.auth.otp_requested.v1'));
    const fieldsFor = (address: string): string[] => {
      const event = events.find((row) => {
        const data = authOtpRequestedV1.data.parse(row.envelope.data);
        return data.email === address.toLowerCase();
      });
      expect(event).toBeDefined();
      return Object.keys(authOtpRequestedV1.data.parse(event!.envelope.data)).sort();
    };
    expect(fieldsFor(known)).toEqual(fieldsFor(unknown));

    const wrong = '000000';
    const knownError = await verifyOtp(db, { email: known, code: wrong }).catch((cause: unknown) => cause);
    const unknownError = await verifyOtp(db, { email: unknown, code: wrong }).catch((cause: unknown) => cause);
    expect(errorCode(knownError)).toBe('invalid_code');
    expect(errorCode(unknownError)).toBe('invalid_code');
  });

  it('compares OTP hashes without trusting caller-supplied lengths', () => {
    const id = '018f0000-0000-7000-8000-000000000001';
    const hash = otpHash(id, '123456');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashesMatch(otpHash(id, '123456'), hash)).toBe(true);
    expect(hashesMatch(otpHash(id, '654321'), hash)).toBe(false);
    expect(hashesMatch(hash.slice(2), hash)).toBe(false);
  });

  it('does not print OTP codes, API keys or emails to the console', async () => {
    const email = 'Arden35@gmail.com';
    const account = { name: 'Wuckert - Murphy', country: 'MX' as const, timezone: 'America/Mexico_City' };
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    try {
      await executeCommand(db, 'waitlist.join', { email }, systemCtx);
      await requestOtp(db, email);
      const otp = await latestOtp(db);
      const verified = await verifyOtp(db, { email, code: otp.code, account });
      const auth = await authenticateApiKey(db, verified.api_key);
      expect(auth).not.toBeNull();
      const ctx: CommandContext = {
        accountId: verified.account_id,
        actor: auth!.actor,
        correlationId: 'cmd_test_correlation',
        scopes: auth!.scopes,
      };
      const issued = (await executeCommand(
        db,
        'apikey.issue',
        { name: 'Automation', scopes: ['leads:read'] },
        ctx,
      )) as IssueOutput;
      await executeCommand(db, 'apikey.revoke', { api_key_id: issued.api_key_id }, ctx);

      const output = spies
        .flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')))
        .join('\n');
      for (const secret of [email, otp.code, verified.api_key, issued.api_key]) {
        expect(output).not.toContain(secret);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('issues a 12h panel session key when session=true', async () => {
    const email = 'Leonardo.Kautzer@gmail.com';
    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    await requestOtp(db, email);
    const otp = await latestOtp(db);
    const before = Date.now();

    const result = await verifyOtp(db, {
      email,
      code: otp.code,
      account: { name: 'Walker - Schuster', country: 'MX', timezone: 'America/Mexico_City' },
      session: true,
    });
    const auth = await authenticateApiKey(db, result.api_key);
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, auth!.actor.id));

    expect(row?.name).toBe('panel session');
    expect(row?.expiresAt?.getTime()).toBeGreaterThanOrEqual(before + 12 * 60 * 60_000 - 5000);
    expect(row?.expiresAt?.getTime()).toBeLessThanOrEqual(Date.now() + 12 * 60 * 60_000 + 5000);
    // A session lives in a browser cookie: it must not be able to mint a permanent key.
    expect(auth!.scopes).not.toContain('apikeys:write');
    expect(row?.scopes).not.toContain('apikeys:write');
    expect(row?.scopes).toContain('leads:read');
  });

  it('still grants a Bearer key from OTP the apikeys:write scope', async () => {
    const email = 'Myrtis91@gmail.com';
    const signed = await signup(db, email);
    const auth = await authenticateApiKey(db, signed.api_key);

    expect(auth?.scopes).toContain('apikeys:write');
  });

  it('treats an expired key as inactive', async () => {
    const signed = await signup(db, 'Kolby_Goldner28@gmail.com');
    await db.update(apiKeys).set({ expiresAt: new Date(Date.now() - 60_000) });

    expect(await authenticateApiKey(db, signed.api_key)).toBeNull();
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.accountId, signed.account_id));
    expect(await apiKeyCanConnect(db, key!.id, signed.account_id)).toBe(false);
  });

  it('logout revokes only the calling api key', async () => {
    const signed = await signup(db, 'Hailey.Von44@yahoo.com');
    const auth = await authenticateApiKey(db, signed.api_key);
    const ctx: CommandContext = {
      accountId: signed.account_id,
      actor: auth!.actor,
      correlationId: 'cmd_test_correlation',
      scopes: auth!.scopes,
    };

    expect(await executeCommand(db, 'auth.logout', {}, ctx)).toEqual({ ok: true });
    expect(await authenticateApiKey(db, signed.api_key)).toBeNull();
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.accountId, signed.account_id));
    expect(row?.revokedAt).toBeInstanceOf(Date);

    const userCtx: CommandContext = {
      ...ctx,
      actor: { type: 'user', id: signed.user_id },
    };
    const forbidden = await executeCommand(db, 'auth.logout', {}, userCtx).catch((cause: unknown) => cause);
    expect(errorCode(forbidden)).toBe('forbidden');
  });

  describe('scope names', () => {
    it('accepts webhooks:write as a named scope and rejects unknown scope names', () => {
      expect(Scope.options).toContain('webhooks:write');
      expect(apikeyIssue.input.parse({ name: 'key', scopes: ['webhooks:write'] }))
        .toMatchObject({ scopes: ['webhooks:write'] });
      expect(() => apikeyIssue.input.parse({ name: 'key', scopes: ['webhooks:root'] })).toThrow();
    });
  });
});

