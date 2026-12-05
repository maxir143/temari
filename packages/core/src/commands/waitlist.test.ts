import { authOtpRequestedV1, commands } from '@temari/contracts';
import * as contractExports from '@temari/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { otpCodes, outbox, users, waitlistEntries } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { COMMAND_ACCESS } from '../identity.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { decodeSecretsKey } from '../secrets.ts';
import { createTestDb } from '../testing.ts';
import { createDefaultHandlers, defaultHandlers } from './index.ts';

const ctx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};
const account = { name: 'Waitlist broker', country: 'MX', timezone: 'America/Mexico_City' } as const;
const originalAllowlist = process.env.SIGNUP_ALLOWLIST;

function handlers() {
  return createDefaultHandlers({
    secretsKey: decodeSecretsKey(process.env.SECRETS_KEY),
    signupAllowlist: process.env.SIGNUP_ALLOWLIST,
  });
}

describe('waitlist signup gate', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(() => {
    if (originalAllowlist === undefined) delete process.env.SIGNUP_ALLOWLIST;
    else process.env.SIGNUP_ALLOWLIST = originalAllowlist;
  });

  const join = (input: Record<string, unknown>) =>
    executeCommand(db, 'waitlist.join', input, ctx);

  async function requestOtp(email: string): Promise<void> {
    await executeCommand(db, 'auth.otp_request', { email }, ctx, handlers());
  }

  async function latestCode(): Promise<string> {
    const events = await db.select().from(outbox);
    const event = events.filter((row) => row.type === 'temari.auth.otp_requested.v1').at(-1);
    return authOtpRequestedV1.data.parse(event?.envelope.data).code;
  }

  const verify = (input: Record<string, unknown>) =>
    executeCommand(db, 'auth.otp_verify', input, ctx, handlers());

  it('joins twice without updating the first entry', async () => {
    expect(await join({ email: 'ana@example.com' })).toEqual({ ok: true });
    expect(await join({ email: 'ana@example.com' })).toEqual({ ok: true });

    const entries = await db.select().from(waitlistEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ email: 'ana@example.com' });
  });

  it('stores one entry for the same email with different casing', async () => {
    await join({ email: 'Ana@Example.com' });
    await join({ email: 'ana@example.com' });

    const entries = await db.select().from(waitlistEntries);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.email).toBe('ana@example.com');
  });

  it('waitlists a non-allowlisted new email without issuing a code', async () => {
    process.env.SIGNUP_ALLOWLIST = 'allowed@example.com';

    const result = await executeCommand(db, 'auth.otp_request', {
      email: 'new@example.com',
    }, ctx, handlers());

    expect(result).toEqual({ ok: true, waitlisted: true });
    expect((await db.select().from(waitlistEntries)).map((row) => row.email)).toEqual([
      'new@example.com',
    ]);
    expect(await db.select().from(otpCodes)).toEqual([]);
    expect(await db.select().from(outbox)).toEqual([]);
  });

  it('sends a code without waitlisting an allowlisted email', async () => {
    process.env.SIGNUP_ALLOWLIST = ' , ALLOWED@Example.COM , ';

    const result = await executeCommand(db, 'auth.otp_request', {
      email: 'allowed@example.com',
    }, ctx, handlers());

    expect(result).toEqual({ ok: true });
    expect(await latestCode()).toMatch(/^[0-9]{6}$/);
    expect(await db.select().from(waitlistEntries)).toEqual([]);
  });

  it('sends a code to an existing user who is not allowlisted', async () => {
    await requestOtp('known@example.com');
    await verify({
      email: 'known@example.com', code: await latestCode(), account,
    });
    process.env.SIGNUP_ALLOWLIST = 'allowed@example.com';

    const result = await executeCommand(db, 'auth.otp_request', {
      email: 'known@example.com',
    }, ctx, handlers());

    expect(result).toEqual({ ok: true });
    expect(await latestCode()).toMatch(/^[0-9]{6}$/);
    expect(await db.select().from(waitlistEntries)).toEqual([]);
  });

  it('rejects a new signup not in the allowlist after a valid code', async () => {
    process.env.SIGNUP_ALLOWLIST = 'new@example.com';
    await requestOtp('new@example.com');
    const code = await latestCode();
    process.env.SIGNUP_ALLOWLIST = 'someone@example.com';

    const error = await verify({ email: 'new@example.com', code, account }).catch((cause) => cause);
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe('signup_not_approved');
    expect(await db.select().from(users)).toEqual([]);
    const [otp] = await db.select().from(otpCodes);
    expect(otp?.consumedAt).toBeInstanceOf(Date);
  });

  it('creates a user for a normalized allowlisted email', async () => {
    process.env.SIGNUP_ALLOWLIST = ' , ALLOWED@Example.COM , someone@example.com, ';
    await requestOtp('allowed@example.com');
    const result = await verify({
      email: 'allowed@example.com', code: await latestCode(), account,
    }) as { created: boolean; user_id: string };

    expect(result.created).toBe(true);
    expect((await db.select().from(users)).map((row) => row.id)).toEqual([result.user_id]);
  });

  it('opens signup when the allowlist has no entries', async () => {
    process.env.SIGNUP_ALLOWLIST = ' , ';
    await requestOtp('open@example.com');
    const result = await verify({
      email: 'open@example.com', code: await latestCode(), account,
    }) as { created: boolean };

    expect(result.created).toBe(true);
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it('lets an existing user log in when not in the allowlist', async () => {
    await requestOtp('known@example.com');
    const first = await verify({
      email: 'known@example.com', code: await latestCode(), account,
    }) as { user_id: string };
    process.env.SIGNUP_ALLOWLIST = 'someone@example.com';

    await requestOtp('known@example.com');
    const second = await verify({
      email: 'known@example.com', code: await latestCode(),
    }) as { created: boolean; user_id: string };

    expect(second.created).toBe(false);
    expect(second.user_id).toBe(first.user_id);
    expect(await db.select().from(users)).toHaveLength(1);
  });
});

describe('waitlist commands', () => {
  it('never registers a waitlist.approve command', () => {
    expect(Object.keys(commands)).toContain('waitlist.join');
    expect(Object.keys(commands)).not.toContain('waitlist.approve');
    expect('waitlistApprove' in contractExports).toBe(false);
    expect(Object.keys(COMMAND_ACCESS)).not.toContain('waitlist.approve');
    expect(Object.keys(defaultHandlers)).not.toContain('waitlist.approve');
  });
});
