import { authOtpRequestedV1 } from '@temari/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { memberships, outbox, users, waitlistEntries } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { decodeSecretsKey } from '../secrets.ts';
import { executeCommand, type CommandContext } from '../pipeline.ts';
import { createDefaultHandlers } from './index.ts';
import { createTestDb } from '../testing.ts';

const ctx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};
const account = { name: 'Waitlist broker', country: 'MX', timezone: 'America/Mexico_City' } as const;

type Db = Awaited<ReturnType<typeof createTestDb>>;

function handlers() {
  return createDefaultHandlers({
    secretsKey: decodeSecretsKey(process.env.SECRETS_KEY),
  });
}

describe('waitlist and concurrent verify', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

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

  it('returns forbidden for an existing user with zero memberships', async () => {
    const email = 'known@example.com';
    await requestOtp(email);
    const first = await verify(email, await latestCode()) as { user_id: string };

    await db.delete(memberships);
    await requestOtp(email);

    const error = await verify(email, await latestCode(), false).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe('forbidden');
    expect((await db.select().from(users)).map((row) => row.id)).toEqual([first.user_id]);
  });

  it('creates one user only under concurrent verifies', async () => {
    const email = 'race-approved@example.com';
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

  it('rejects unicode lookalikes and a trailing dot', async () => {
    const email = 'allowed@example.com';
    await requestOtp(email);
    const code = await latestCode();
    for (const lookalike of ['allowed＠example.com', 'allowed@example.com.', 'allowed@examplе.com']) {
      await expect(verify(lookalike, code)).rejects.toMatchObject({ code: 'invalid_input' });
    }
    await expect(verify('allowed@example.com', code)).resolves.toMatchObject({ created: true });

    expect((await db.select().from(users)).map((row) => row.email)).toEqual(['allowed@example.com']);
  });
});
