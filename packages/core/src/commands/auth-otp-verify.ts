import { authOtpVerify } from '@temari/contracts';
import { and, desc, eq, gt, gte, isNull, lt, sql } from 'drizzle-orm';
import { apiKeys, memberships, otpCodes, users } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import {
  ROLE_SCOPES,
  hashesMatch,
  insertApiKey,
  type OtpHasher,
  type Role,
  type Scope,
} from '../identity.ts';
import { newId } from '../ids.ts';
import type { EmittedEvent, Handler } from '../pipeline.ts';
import { createAccount } from './account-create.ts';

const MAX_ATTEMPTS = 5;
const MAX_ATTEMPTS_PER_HOUR = 10;
const HOUR_MS = 60 * 60_000;

export function parseAllowlist(value: string | undefined): Set<string> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export type AuthOtpVerifyConfig = { signupAllowlist?: string; otpHash: OtpHasher };

export function createAuthOtpVerifyHandler(config: AuthOtpVerifyConfig): Handler {
  return async (tx, input) => {
    const parsed = authOtpVerify.input.parse(input);

    const [codeRow] = await tx
      .select()
      .from(otpCodes)
      .where(
        and(
          eq(otpCodes.email, parsed.email),
          isNull(otpCodes.consumedAt),
          gt(otpCodes.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(otpCodes.createdAt), desc(otpCodes.id))
      .limit(1)
      .for('update');
    if (!codeRow || codeRow.attempts >= MAX_ATTEMPTS) throw new CommandError('invalid_code');

    const [attempts] = await tx
      .select({ total: sql<number>`coalesce(sum(${otpCodes.attempts}), 0)::int` })
      .from(otpCodes)
      .where(
        and(
          eq(otpCodes.email, parsed.email),
          gte(otpCodes.createdAt, new Date(Date.now() - HOUR_MS)),
        ),
      );
    if (Number(attempts?.total ?? 0) >= MAX_ATTEMPTS_PER_HOUR) {
      throw new CommandError('invalid_code');
    }

    const givenHash = config.otpHash(codeRow.id, parsed.code);
    if (!hashesMatch(givenHash, codeRow.codeHash)) {
      await tx
        .update(otpCodes)
        .set({ attempts: sql`${otpCodes.attempts} + 1` })
        .where(eq(otpCodes.id, codeRow.id));
      return { output: null, events: [], fail: new CommandError('invalid_code') };
    }

    const [user] = await tx.select().from(users).where(eq(users.email, parsed.email)).limit(1);
    const events: EmittedEvent[] = [];
    let userId: string;
    let accountId: string;
    let scopes: Scope[];
    let created = false;

    if (!user) {
      const allowlist = parseAllowlist(config.signupAllowlist);
      if (allowlist.size > 0 && !allowlist.has(parsed.email)) {
        // Consume the valid code before failing: the gate must not be an OTP oracle.
        await tx
          .update(otpCodes)
          .set({ consumedAt: new Date() })
          .where(and(eq(otpCodes.id, codeRow.id), isNull(otpCodes.consumedAt)));
        return { output: null, events: [], fail: new CommandError('signup_not_approved') };
      }
      if (!parsed.account) throw new CommandError('account_required');
      userId = newId();
      await tx.insert(users).values({ id: userId, email: parsed.email });
      const account = await createAccount(tx, parsed.account);
      accountId = account.accountId;
      events.push(account.event);
      await tx.insert(memberships).values({ accountId, userId, role: 'owner' });
      scopes = [...ROLE_SCOPES.owner];
      created = true;
    } else {
      userId = user.id;
      const memberRows = await tx
        .select()
        .from(memberships)
        .where(eq(memberships.userId, user.id));
      let role: Role;
      if (parsed.account_id) {
        const membership = memberRows.find((row) => row.accountId === parsed.account_id);
        if (!membership) throw new CommandError('forbidden');
        accountId = membership.accountId;
        role = membership.role as Role;
      } else if (memberRows.length === 1) {
        accountId = memberRows[0]!.accountId;
        role = memberRows[0]!.role as Role;
      } else if (memberRows.length === 0) {
        throw new CommandError('forbidden');
      } else {
        throw new CommandError('account_choice_required');
      }
      scopes = [...ROLE_SCOPES[role]];
    }

    await tx
      .update(otpCodes)
      .set({ consumedAt: new Date() })
      .where(and(eq(otpCodes.id, codeRow.id), isNull(otpCodes.consumedAt)));
    const key = await insertApiKey(tx, {
      accountId,
      userId,
      name: parsed.session ? 'panel session' : 'otp',
      // A browser-held session must not be able to mint a permanent integration key.
      scopes: parsed.session ? scopes.filter((scope) => scope !== 'apikeys:write') : scopes,
      ...(parsed.session ? { expiresAt: new Date(Date.now() + 12 * 60 * 60_000) } : {}),
    });

    if (parsed.session) {
      // No scheduler: each login cleans up only this User's expired sessions here.
      await tx
        .delete(apiKeys)
        .where(
          and(
            eq(apiKeys.accountId, accountId),
            eq(apiKeys.createdByUserId, userId),
            eq(apiKeys.name, 'panel session'),
            lt(apiKeys.expiresAt, sql`now()`),
          ),
        );
    }

    return {
      output: { api_key: key.api_key, account_id: accountId, user_id: userId, created },
      events,
    };
  };
}
