import { authOtpRequestedV1 } from '@temari/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accounts, apiKeys, memberships, otpCodes, outbox, users, waitlistEntries } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import { decodeSecretsKey } from '../secrets.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createDefaultHandlers } from './index.ts';
import { createTestDb } from '../testing.ts';
import { parseAllowlist } from './auth-otp-verify.ts';

const ctx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};
const account = { name: 'Waitlist broker', country: 'MX', timezone: 'America/Mexico_City' } as const;
const otherEmail = 'different@example.com';
const originalAllowlist = process.env.SIGNUP_ALLOWLIST;

type Db = Awaited<ReturnType<typeof createTestDb>>;

function handlers() {
  return createDefaultHandlers({
    secretsKey: decodeSecretsKey(process.env.SECRETS_KEY),
    signupAllowlist: process.env.SIGNUP_ALLOWLIST,
  });
}

function setAllowlist(value: string | undefined): void {
  if (value === undefined) delete process.env.SIGNUP_ALLOWLIST;
  else process.env.SIGNUP_ALLOWLIST = value;
}

describe('waitlist gate: no enumeration and no bypass', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(() => setAllowlist(originalAllowlist));

  const join = (email: string, extra: Record<string, unknown> = {}) =>
    executeCommand(db, 'waitlist.join', { email, ...extra }, ctx);
  const verify = (email: string, code: string, withAccount = true) =>
    executeCommand(db, 'auth.otp_verify', {
      email,
      code,
      ...(withAccount ? { account } : {}),
    }, ctx, handlers());

  async function requestOtp(email: string): Promise<void> {
    await executeCommand(db, 'auth.otp_request', { email }, ctx, handlers());
  }

  async function latestCode(): Promise<string> {
    const events = await db.select().from(outbox);
    const event = events.filter((row) => row.type === 'temari.auth.otp_requested.v1').at(-1);
    return authOtpRequestedV1.data.parse(event?.envelope.data).code;
  }

  it('returns invalid_code, never signup_not_approved, before a valid code', async () => {
    const email = 'probe@example.com';
    setAllowlist(email);
    await requestOtp(email);
    setAllowlist(otherEmail);
    const valid = await latestCode();
    const wrong = valid === '000000' ? '000001' : '000000';

    await expect(verify(email, wrong)).rejects.toMatchObject({ code: 'invalid_code' });
    await expect(verify('never@example.com', valid)).rejects.toMatchObject({ code: 'invalid_code' });
    await expect(verify(email, valid)).rejects.toMatchObject({ code: 'signup_not_approved' });

    // The gate consumed the valid code on failure, so retrying it is an invalid code.
    await expect(verify(email, valid)).rejects.toMatchObject({ code: 'invalid_code' });
    expect(await db.select().from(users)).toEqual([]);
    expect(await db.select().from(accounts)).toEqual([]);
    expect(await db.select().from(apiKeys)).toEqual([]);
    expect(await db.select().from(waitlistEntries)).toEqual([]);
    const [otp] = await db.select().from(otpCodes);
    expect(otp?.consumedAt).toBeInstanceOf(Date);
    expect(otp?.attempts).toBe(1);
  });

  it('normalizes case and whitespace in the allowlist', async () => {
    setAllowlist(' , MIXED@Example.COM , other@example.com, ');
    await requestOtp(' MIXED@EXAMPLE.com ');
    const result = await verify('mixed@EXAMPLE.COM', await latestCode()) as { created: boolean };
    expect(result.created).toBe(true);
    expect(await db.select().from(users)).toHaveLength(1);

    // A different email must not open the gate.
    setAllowlist(otherEmail);
    await requestOtp(otherEmail);
    const otherCode = await latestCode();
    setAllowlist('mixed@example.com');
    await expect(verify(otherEmail, otherCode)).rejects.toMatchObject({
      code: 'signup_not_approved',
    });
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it('never gates an existing user with a membership', async () => {
    const email = 'known-member@example.com';
    setAllowlist(email);
    await requestOtp(email);
    const first = await verify(email, await latestCode()) as { user_id: string };

    setAllowlist(otherEmail);
    await requestOtp(email);
    const second = await verify(email, await latestCode()) as { created: boolean; user_id: string };
    expect(second).toMatchObject({ created: false, user_id: first.user_id });

    const keys = await db.select().from(apiKeys);
    expect(keys).toHaveLength(2);
    expect(keys.map((row) => row.createdByUserId)).toEqual([first.user_id, first.user_id]);
    expect((await db.select().from(users)).map((row) => row.id)).toEqual([first.user_id]);
    expect(await db.select().from(memberships)).toHaveLength(1);
  });

  it('does not consult the gate for an existing user with zero memberships', async () => {
    const email = 'known@example.com';
    await requestOtp(email);
    const first = await verify(email, await latestCode()) as { user_id: string };

    setAllowlist(otherEmail);
    await db.delete(memberships);
    await requestOtp(email);

    const error = await verify(email, await latestCode(), false).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe('forbidden');
    expect((error as CommandError).code).not.toBe('signup_not_approved');
    expect((await db.select().from(users)).map((row) => row.id)).toEqual([first.user_id]);
  });

  it('consumes one code once under concurrent verifies (unapproved)', async () => {
    const email = 'race-unapproved@example.com';
    setAllowlist(email);
    await requestOtp(email);
    setAllowlist(otherEmail);
    const code = await latestCode();

    const results = await Promise.allSettled([
      verify(email, code),
      verify(email, code),
    ]);
    const codes = results.map((result) => result.status === 'rejected'
      ? (result.reason as CommandError).code
      : 'fulfilled');

    expect(codes).toContain('signup_not_approved');
    expect(codes).toContain('invalid_code');
    expect(await db.select().from(users)).toEqual([]);
  });

  it('creates one user only under concurrent verifies (allowlisted)', async () => {
    const email = 'race-approved@example.com';
    process.env.SIGNUP_ALLOWLIST = email;
    await requestOtp(email);
    const code = await latestCode();

    const results = await Promise.allSettled([
      verify(email, code),
      verify(email, code),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'invalid_code' });
    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(memberships)).toHaveLength(1);
  });

  it('enforces input limits on the public join contract', async () => {
    const invalid = [
      { email: `${'a'.repeat(250)}@example.com` },
      { email: 'not-an-email' },
    ];
    for (const extra of invalid) {
      await expect(join('limits@example.com', extra)).rejects.toMatchObject({
        code: 'invalid_input',
      });
    }
    expect(await db.select().from(waitlistEntries)).toEqual([]);

    expect(await join('limits@example.com')).toEqual({ ok: true });
    expect(await db.select().from(waitlistEntries)).toHaveLength(1);
  });

  it('keeps plus addressing exact in the allowlist', async () => {
    setAllowlist('plus+tag@example.com');
    await requestOtp('plus+tag@example.com');
    const code = await latestCode();
    setAllowlist('plus@example.com');
    await expect(verify('plus+tag@example.com', code)).rejects.toMatchObject({
      code: 'signup_not_approved',
    });

    setAllowlist(' PLUS+TAG@EXAMPLE.COM , ');
    await requestOtp('plus+tag@example.com');
    await expect(verify('plus+tag@example.com', await latestCode())).resolves.toMatchObject({
      created: true,
    });
    expect((await db.select().from(users)).map((row) => row.email)).toContain('plus+tag@example.com');
  });

  it('does not normalize unicode lookalikes or a trailing dot', async () => {
    setAllowlist('allowed@example.com');
    await requestOtp('allowed@example.com');
    const code = await latestCode();
    for (const lookalike of ['allowed＠example.com', 'allowed@example.com.', 'allowed@examplе.com']) {
      await expect(verify(lookalike, code)).rejects.toMatchObject({ code: 'invalid_input' });
    }
    await expect(verify('allowed@example.com', code)).resolves.toMatchObject({ created: true });

    setAllowlist('other@example.com');
    await requestOtp('other@example.com');
    const otherCode = await latestCode();
    setAllowlist('other＠example.com');
    await expect(verify('other@example.com', otherCode)).rejects.toMatchObject({
      code: 'signup_not_approved',
    });

    setAllowlist('later@example.com');
    await requestOtp('later@example.com');
    const laterCode = await latestCode();
    setAllowlist('later@example.com.');
    await expect(verify('later@example.com', laterCode)).rejects.toMatchObject({
      code: 'signup_not_approved',
    });
    expect((await db.select().from(users)).map((row) => row.email)).toEqual(['allowed@example.com']);
  });

  it('reads the allowlist env on every verification, even within one process', async () => {
    for (const email of ['one@example.com', 'two@example.com']) {
      setAllowlist(email);
      await requestOtp(email);
      await expect(verify(email, await latestCode())).resolves.toMatchObject({ created: true });
    }

    setAllowlist(undefined);
    await requestOtp('open@example.com');
    await expect(verify('open@example.com', await latestCode())).resolves.toMatchObject({ created: true });

    await requestOtp('late@example.com');
    const lateCode = await latestCode();
    setAllowlist('nobody@example.com');
    await expect(verify('late@example.com', lateCode)).rejects.toMatchObject({
      code: 'signup_not_approved',
    });

    expect((await db.select().from(users)).map((row) => row.email)).toEqual([
      'one@example.com', 'two@example.com', 'open@example.com',
    ]);
  });

  it('treats whitespace-only allowlist values as open signup', async () => {
    for (const [index, value] of ['', ' , ,\t ', '\u3000'].entries()) {
      setAllowlist(value);
      const email = `open${index}@example.com`;
      await requestOtp(email);
      await expect(verify(email, await latestCode())).resolves.toMatchObject({ created: true });
    }
    expect((await db.select().from(users)).map((row) => row.email)).toEqual([
      'open0@example.com', 'open1@example.com', 'open2@example.com',
    ]);
  });

  it('does not grant signup from a waitlist entry', async () => {
    await db.insert(waitlistEntries).values({
      id: newId(),
      email: 'approved@example.com',
    });
    setAllowlist('approved@example.com');
    await requestOtp('approved@example.com');
    const code = await latestCode();
    setAllowlist(otherEmail);
    await expect(verify('approved@example.com', code)).rejects.toMatchObject({
      code: 'signup_not_approved',
    });

    setAllowlist('allowed@example.com');
    await requestOtp('allowed@example.com');
    await expect(verify('allowed@example.com', await latestCode())).resolves.toMatchObject({
      created: true,
    });
    expect((await db.select().from(waitlistEntries)).map((row) => row.email)).toEqual([
      'approved@example.com',
    ]);
  });
});

describe('parseAllowlist', () => {
  it('trims, lowercases and drops empty items, including when unset', () => {
    expect([...parseAllowlist(' One@Example.COM , ,two@example.com, ')]).toEqual([
      'one@example.com', 'two@example.com',
    ]);
    expect([...parseAllowlist(' , ')]).toEqual([]);
    expect([...parseAllowlist(undefined)]).toEqual([]);
    expect([...parseAllowlist('user+tag@EXAMPLE.com')]).toEqual(['user+tag@example.com']);
    expect([...parseAllowlist('allowed＠example.com')]).toEqual(['allowed＠example.com']);
  });
});
