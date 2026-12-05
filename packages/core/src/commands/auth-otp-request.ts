import { randomInt } from 'node:crypto';
import { authOtpRequest } from '@temari/contracts';
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { otpCodes, users, waitlistEntries } from '../db/schema.ts';
import type { OtpHasher } from '../identity.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import { parseAllowlist } from './auth-otp-verify.ts';

const WINDOW_MS = 10 * 60_000;
const MAX_CODES = 3;

export type AuthOtpRequestConfig = { signupAllowlist?: string; otpHash: OtpHasher };

export function createAuthOtpRequestHandler(config: AuthOtpRequestConfig): Handler {
  return async (tx, input) => {
    const { email } = authOtpRequest.input.parse(input);

    const allowlist = parseAllowlist(config.signupAllowlist);
    if (allowlist.size > 0 && !allowlist.has(email)) {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
      if (!user) {
        await tx.insert(waitlistEntries).values({ id: newId(), email })
          .onConflictDoNothing({ target: waitlistEntries.email });
        return { output: { ok: true, waitlisted: true }, events: [] };
      }
    }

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

    return {
      output: { ok: true },
      events: [
        {
          type: 'temari.auth.otp_requested.v1',
          accountId: null,
          subject: `otp/${id}`,
          data: { email, code, expires_at: expiresAt.toISOString() },
        },
      ],
    };
  };
}
