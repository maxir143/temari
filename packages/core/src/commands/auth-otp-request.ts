import { randomInt } from 'node:crypto';
import { authOtpRequest } from '@temari/contracts';
import { and, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { accounts, memberships, otpCodes, users, webhookSubscriptions } from '../db/schema.ts';
import type { OtpHasher } from '../identity.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent, Handler, Tx } from '../pipeline.ts';

const WINDOW_MS = 10 * 60_000;
const MAX_CODES = 3;
const OTP_EVENT = 'temari.auth.otp_requested.v1';

/** Public command runs without a tenant scope; probe one account's webhook under its RLS scope. */
async function hasActiveOtpSubscription(tx: Tx, accountId: string): Promise<boolean> {
  await tx.execute(sql`SELECT set_config('app.account_id', ${accountId}, true)`);
  try {
    const [row] = await tx
      .select({ one: sql<number>`1` })
      .from(webhookSubscriptions)
      .where(and(
        eq(webhookSubscriptions.accountId, accountId),
        eq(webhookSubscriptions.status, 'active'),
        isNull(webhookSubscriptions.deletedAt),
        sql`${webhookSubscriptions.eventTypes} @> ARRAY[${OTP_EVENT}]::text[]`,
      ))
      .limit(1);
    return Boolean(row);
  } finally {
    await tx.execute(sql`SELECT set_config('app.account_id', '', true)`);
  }
}

export type AuthOtpRequestConfig = { otpHash: OtpHasher };

export function createAuthOtpRequestHandler(config: AuthOtpRequestConfig): Handler {
  return async (tx, input) => {
    const { email } = authOtpRequest.input.parse(input);

    // Expired codes keep an email address and a code hash for no purpose.
    await tx.delete(otpCodes).where(and(
      eq(otpCodes.email, email),
      lt(otpCodes.expiresAt, sql`now()`),
    ));

    // shortcut: consumed codes count toward the 3 per 10 min send limit, refine if users complain
    const recent = await tx
      .select({ id: otpCodes.id })
      .from(otpCodes)
      .where(and(eq(otpCodes.email, email), gte(otpCodes.createdAt, new Date(Date.now() - WINDOW_MS))))
      .limit(MAX_CODES);
    if (recent.length >= MAX_CODES) {
      return { output: { ok: true }, events: [] };
    }

    const id = newId();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + WINDOW_MS);

    await tx.insert(otpCodes).values({
      id,
      email,
      codeHash: config.otpHash(id, code),
      expiresAt,
    });

    const scope = await tx
      .select({ accountId: accounts.id, otpChannel: accounts.otpChannel })
      .from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id))
      .innerJoin(accounts, eq(accounts.id, memberships.accountId))
      .where(eq(users.email, email));

    const webhookAccounts: string[] = [];
    let logFallback = scope.length === 0;
    for (const row of scope) {
      if (row.otpChannel === 'webhook' && await hasActiveOtpSubscription(tx, row.accountId)) {
        webhookAccounts.push(row.accountId);
      } else {
        logFallback = true;
      }
    }

    const event = {
      type: 'temari.auth.otp_requested.v1' as const,
      subject: `otp/${id}`,
      data: { email, code, expires_at: expiresAt.toISOString() },
    };
    const events: EmittedEvent[] = [];
    if (logFallback || webhookAccounts.length === 0) {
      events.push({ ...event, accountId: null });
    }
    for (const accountId of webhookAccounts) {
      events.push({ ...event, accountId });
    }

    return { output: { ok: true }, events };
  };
}
