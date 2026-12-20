import { authOtpRequestedV1, commands, EventEnvelope, type CommandName, type Scope } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from './db/client.ts';
import { accounts, apiKeys, idempotencyKeys, memberships, outbox, users } from './db/schema.ts';
import { CommandError } from './errors.ts';
import { COMMAND_ACCESS } from './identity.ts';
import { newId } from './ids.ts';
import { executeCommand, type CommandContext, type Handler, type Tx } from './pipeline.ts';
import { createTestDb } from './testing.ts';

// account.create is no longer in the catalog; these pipeline tests use a
// public catalog command with an explicit handler that still writes an account.
const command: CommandName = 'auth.otp_request';
const validInput = { email: 'broker@temari.local' };

const ctx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};
const probeAccountId = '018f0000-0000-7000-8000-00000000000a';
const probeEmail = 'broker@temari.local';

type SecretProbe = {
  input: unknown;
  output: Record<string, unknown>;
  scopes: Scope[];
  secret: string;
};

const oneTimeProbes: Record<string, SecretProbe> = {
  'auth.otp_verify': {
    input: { email: probeEmail, code: '123456' },
    output: {
      api_key: 'tmr_probe_otp',
      account_id: probeAccountId,
      user_id: newId(),
      created: false,
    },
    scopes: [],
    secret: 'tmr_probe_otp',
  },
  'connection.create': {
    input: { source: 'api', name: 'probe' },
    output: { connection_id: newId(), secret: 'tmrs_probe_connection' },
    scopes: ['connections:write'],
    secret: 'tmrs_probe_connection',
  },
};

/** Every output field that can carry a one-time secret, straight from the contracts catalog. */
function commandsWithSecretOutput(): string[] {
  return Object.entries(commands)
    .filter(([, contract]) => Object.keys((contract.output as { shape: object }).shape ?? {})
      // Ids are handles, not values: only fields that can carry a credential count.
      .some((field) => !field.endsWith('_id') && /secret|api_key|apikey|token/i.test(field)))
    .map(([name]) => name)
    .sort();
}

function accountHandler(name: string): Handler {
  return async (tx: Tx) => {
    const accountId = newId();
    await tx.insert(accounts).values({
      id: accountId,
      name,
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    return {
      output: { ok: true },
      events: [
        {
          type: 'temari.account.created.v1',
          accountId,
          subject: `account/${accountId}`,
          data: { account_id: accountId, name, country: 'MX', ref_source: null, ref_id: null },
        },
      ],
    };
  };
}

async function rowCounts(db: Db) {
  return {
    accounts: (await db.select().from(accounts)).length,
    outbox: (await db.select().from(outbox)).length,
  };
}

describe('executeCommand', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('writes the account and one valid outbox event in one transaction', async () => {
    const output = await executeCommand(db, command, validInput, ctx, {
      [command]: accountHandler('Test broker'),
    });

    expect(output).toEqual({ ok: true });
    expect(await rowCounts(db)).toEqual({ accounts: 1, outbox: 1 });

    const [account] = await db.select().from(accounts);
    const [row] = await db.select().from(outbox);
    expect(account?.country).toBe('MX');
    expect(row?.accountId).toBe(account?.id);

    const envelope = EventEnvelope.parse(row?.envelope);
    expect(envelope.type).toBe('temari.account.created.v1');
    expect(envelope.subject).toBe(`account/${account?.id}`);
    expect(envelope.temaricorrelation).toBe(ctx.correlationId);
    expect(envelope.temariactor).toEqual(ctx.actor);
    expect(envelope.data).toEqual({
      account_id: account?.id,
      name: 'Test broker',
      country: 'MX',
      ref_source: null,
      ref_id: null,
    });
  });

  it('rejects invalid input without writing either table', async () => {
    const error = await executeCommand(db, command, { email: 'not-an-email' }, ctx).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe('invalid_input');
    expect(await rowCounts(db)).toEqual({ accounts: 0, outbox: 0 });
  });

  it('rolls back state and outbox rows when the handler throws', async () => {
    const handlers = {
      [command]: async (tx: Tx) => {
        await tx.insert(accounts).values({
          id: newId(),
          name: 'Broken',
          country: 'ES',
          timezone: 'Europe/Madrid',
        });
        throw new Error('handler failed');
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(db, command, validInput, ctx, handlers)).rejects.toThrow(
      'handler failed',
    );

    expect(await rowCounts(db)).toEqual({ accounts: 0, outbox: 0 });
  });

  it('retries a wrapped unique violation once and succeeds', async () => {
    let calls = 0;
    const handlers = {
      [command]: async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new Error('duplicate'), { cause: { code: '23505' } });
        }
        return { output: { ok: true }, events: [] };
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(db, command, validInput, ctx, handlers)).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it('propagates a second unique violation', async () => {
    let calls = 0;
    const handlers = {
      [command]: async () => {
        calls += 1;
        throw Object.assign(new Error('duplicate'), { code: '23505' });
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    const error = await executeCommand(db, command, validInput, ctx, handlers).catch(
      (cause: unknown) => cause,
    );
    expect(error).toMatchObject({ code: '23505', message: 'duplicate' });
    expect(calls).toBe(2);
  });

  it('commits handler writes but drops events and idempotency when the handler returns fail', async () => {
    const accountId = newId();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Existing broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });

    const handlers = {
      [command]: async (tx: Tx) => {
        const createdId = newId();
        await tx.insert(accounts).values({
          id: createdId,
          name: 'Committed failure',
          country: 'MX',
          timezone: 'America/Mexico_City',
        });
        return {
          output: { ok: true },
          events: [
            {
              type: 'temari.account.created.v1',
              accountId: createdId,
              subject: `account/${createdId}`,
              data: { account_id: createdId, name: 'Committed failure', country: 'MX', ref_source: null, ref_id: null },
            },
          ],
          fail: new CommandError('invalid_code'),
        };
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    const error = await executeCommand(
      db,
      command,
      validInput,
      { ...ctx, accountId, idempotencyKey: 'commit-fail' },
      handlers,
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe('invalid_code');
    expect(await rowCounts(db)).toEqual({ accounts: 2, outbox: 0 });
    expect(await db.select().from(idempotencyKeys)).toEqual([]);
  });

  it('rolls back the outbox row too when output validation fails after insertion', async () => {
    const handlers = {
      [command]: async (tx: Tx) => {
        const accountId = newId();
        await tx.insert(accounts).values({
          id: accountId,
          name: 'Broken after insert',
          country: 'MX',
          timezone: 'America/Mexico_City',
        });
        return {
          output: { ok: 'not-true' },
          events: [
            {
              type: 'temari.account.created.v1',
              accountId,
              subject: `account/${accountId}`,
              data: { account_id: accountId, name: 'Broken after insert', country: 'MX', ref_source: null, ref_id: null },
            },
          ],
        };
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(db, command, validInput, ctx, handlers)).rejects.toThrow();

    expect(await rowCounts(db)).toEqual({ accounts: 0, outbox: 0 });
  });

  it('rejects an unknown command', async () => {
    const error = await executeCommand(db, 'nope' as CommandName, {}, ctx).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe('unknown_command');
    expect(await rowCounts(db)).toEqual({ accounts: 0, outbox: 0 });
  });

  it('rejects a prototype key as an unknown command', async () => {
    const error = await executeCommand(db, 'toString' as CommandName, {}, ctx).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).code).toBe('unknown_command');
    expect(await rowCounts(db)).toEqual({ accounts: 0, outbox: 0 });
  });

  it('replays the stored result for a repeated idempotency key', async () => {
    const accountId = newId();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Existing broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });

    let calls = 0;
    const handlers = {
      [command]: async (tx: Tx) => {
        calls += 1;
        const createdId = newId();
        await tx.insert(accounts).values({
          id: createdId,
          name: 'Idempotent',
          country: 'MX',
          timezone: 'America/Mexico_City',
        });
        return {
          output: { ok: true },
          events: [
            {
              type: 'temari.account.created.v1',
              accountId: createdId,
              subject: `account/${createdId}`,
              data: { account_id: createdId, name: 'Idempotent', country: 'MX', ref_source: null, ref_id: null },
            },
          ],
        };
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    const scopedCtx: CommandContext = { ...ctx, accountId, idempotencyKey: 'idem-replay' };
    const first = await executeCommand(db, command, validInput, scopedCtx, handlers);
    const [eventBeforeReplay] = await db.select().from(outbox);
    const second = await executeCommand(db, command, validInput, scopedCtx, handlers);

    expect(second).toEqual(first);
    expect(calls).toBe(1);
    expect(await rowCounts(db)).toEqual({ accounts: 2, outbox: 1 });
    const [eventAfterReplay] = await db.select().from(outbox);
    expect(eventAfterReplay?.id).toBe(eventBeforeReplay?.id);

    const [row] = await db.select().from(idempotencyKeys);
    expect(row).toMatchObject({
      accountId,
      key: 'idem-replay',
      command,
      result: first,
    });
  });

  it('never stores a one-time api key in idempotency results', async () => {
    const accountId = newId();
    const userId = newId();
    const keyId = newId();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Existing broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    await db.insert(users).values({ id: userId, email: 'owner@example.com' });
    await db.insert(memberships).values({ accountId, userId, role: 'owner' });
    await db.insert(apiKeys).values({
      id: keyId,
      accountId,
      createdByUserId: userId,
      name: 'owner',
      prefix: 'tmr_owner',
      keyHash: 'owner-key-hash',
      scopes: ['apikeys:write', 'leads:read'],
    });

    const issuerCtx: CommandContext = {
      accountId,
      actor: { type: 'api_key', id: keyId },
      correlationId: 'cmd_test_correlation',
      scopes: ['apikeys:write', 'leads:read'],
      idempotencyKey: 'issue-once',
    };
    const input = { name: 'ops', scopes: ['leads:read'] };
    const issued = await executeCommand(db, 'apikey.issue', input, issuerCtx) as {
      api_key: string;
    };
    expect(issued.api_key).toMatch(/^tmr_/);

    const [row] = await db.select().from(idempotencyKeys);
    expect(row).toMatchObject({ command: 'apikey.issue', key: 'issue-once' });
    expect(row?.result).toBeNull();
    expect(JSON.stringify(row)).not.toContain(issued.api_key);

    await expect(executeCommand(db, 'apikey.issue', input, issuerCtx)).rejects.toMatchObject({
      code: 'idempotency_conflict',
      message: 'one-time secret cannot be replayed',
    });
  });

  it('rejects reusing an idempotency key for another command', async () => {
    const accountId = newId();
    await db.insert(accounts).values({
      id: accountId,
      name: 'Existing broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });

    const otherName = 'test.other';
    const allCommands = commands as Record<string, unknown>;
    const access = COMMAND_ACCESS as Record<string, string>;
    allCommands[otherName] = { ...commands[command], name: otherName };
    access[otherName] = 'public';

    try {
      let otherCalls = 0;
      const handlers = {
        [command]: accountHandler('Conflict'),
        [otherName]: async () => {
          otherCalls += 1;
          return { output: { ok: true }, events: [] };
        },
      } as unknown as Record<CommandName, Handler>;

      const scopedCtx: CommandContext = { ...ctx, accountId, idempotencyKey: 'idem-conflict' };
      await executeCommand(db, command, validInput, scopedCtx, handlers);

      const error = await executeCommand(
        db,
        otherName as CommandName,
        validInput,
        scopedCtx,
        handlers,
      ).catch((cause: unknown) => cause);

      expect(error).toBeInstanceOf(CommandError);
      expect((error as CommandError).code).toBe('idempotency_conflict');
      expect(otherCalls).toBe(0);
      expect(await rowCounts(db)).toEqual({ accounts: 2, outbox: 1 });
    } finally {
      delete allCommands[otherName];
      delete access[otherName];
    }
  });

  describe('one-time secrets', () => {
    beforeEach(async () => {
      await db.insert(accounts).values({
        id: probeAccountId,
        name: 'Probe broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
      });
    });

    it('lists exactly the commands whose output can carry a secret or key', () => {
      expect(commandsWithSecretOutput()).toEqual([
        'apikey.exchange',
        'apikey.issue',
        'apikey.setup_issue',
        'auth.otp_verify',
        'connection.create',
        'webhook.create',
      ]);
    });

    for (const [name, probe] of Object.entries(oneTimeProbes)) {
      it(`never stores or replays the secret from ${name}`, async () => {
        const secretCtx: CommandContext = {
          accountId: probeAccountId,
          actor: { type: 'api_key', id: newId() },
          scopes: probe.scopes,
          correlationId: ctx.correlationId,
          idempotencyKey: `once-${name}`,
        };
        const handlers = {
          [name]: async () => ({ output: probe.output, events: [] }),
        } as Partial<Record<CommandName, Handler>>;

        const first = await executeCommand(db, name as CommandName, probe.input, secretCtx, handlers);
        expect(first).toEqual(probe.output);

        const stored = await db.select().from(idempotencyKeys);
        expect(stored).toHaveLength(1);
        expect(stored[0]?.result).toBeNull();
        expect(JSON.stringify(stored)).not.toContain(probe.secret);

        const replay = await executeCommand(db, name as CommandName, probe.input, secretCtx, handlers)
          .catch((cause: unknown) => cause);
        expect(replay).toBeInstanceOf(CommandError);
        expect(replay).toMatchObject({
          code: 'idempotency_conflict',
          message: 'one-time secret cannot be replayed',
        });
        expect(await db.select().from(idempotencyKeys)).toHaveLength(1);
      });
    }

    it('does not persist the real key issued by auth.otp_verify', async () => {
      const userId = newId();
      await db.insert(users).values({ id: userId, email: probeEmail });
      await db.insert(memberships).values({ accountId: probeAccountId, userId, role: 'owner' });

      const systemCtx: CommandContext = {
        accountId: probeAccountId,
        actor: { type: 'system', id: 'test_runner' },
        correlationId: ctx.correlationId,
      };
      await executeCommand(db, 'waitlist.join', { email: probeEmail }, systemCtx);
      await executeCommand(db, 'auth.otp_request', { email: probeEmail }, systemCtx);

      const [otpEvent] = await db.select().from(outbox)
        .where(eq(outbox.type, 'temari.auth.otp_requested.v1'));
      const { code } = authOtpRequestedV1.data.parse(otpEvent?.envelope.data);
      const otpCtx: CommandContext = {
        ...systemCtx,
        idempotencyKey: 'otp-once',
      };

      const issued = await executeCommand(db, 'auth.otp_verify', { email: probeEmail, code }, otpCtx) as {
        api_key: string;
      };
      expect(issued.api_key).toMatch(/^tmr_/);

      const stored = await db.select().from(idempotencyKeys);
      expect(stored).toHaveLength(1);
      expect(stored[0]?.result).toBeNull();
      expect(JSON.stringify(stored)).not.toContain(issued.api_key);

      const replay = await executeCommand(db, 'auth.otp_verify', { email: probeEmail, code }, otpCtx)
        .catch((cause: unknown) => cause);
      expect(replay).toMatchObject({ code: 'idempotency_conflict' });
    });
  });
});
