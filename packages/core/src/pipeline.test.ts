import { commands, EventEnvelope, type CommandName, type Scope } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountA,
  assistantActor,
  context as leadContext,
  freshDb,
  seedLead,
  userActor,
} from './conversations/test-support.ts';
import { leadMergeHandler } from './commands/lead-merge.ts';
import type { Db } from './db/client.ts';
import { accounts, idempotencyKeys, leadMerges, leads, outbox } from './db/schema.ts';
import { CommandError } from './errors.ts';
import { COMMAND_ACCESS } from './identity.ts';
import { newId } from './ids.ts';
import { executeCommand, type CommandContext, type Handler, type Tx } from './pipeline.ts';
import { createTestAccount, createTestDb } from './testing.ts';

const probeAccountId = '018f0000-0000-7000-8000-00000000000a';
const command: CommandName = 'conversation.ensure';
const validInput = { lead_id: probeAccountId };

const ctx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};
const probeEmail = 'broker@temari.local';

type SecretProbe = {
  input: unknown;
  output: Record<string, unknown>;
  scopes: Scope[];
  secret: string;
};

const oneTimeProbes: Record<string, SecretProbe> = {
  'account.create': {
    input: {
      email: 'probe-create@temari.local',
      name: 'Probe',
      country: 'MX',
      timezone: 'America/Mexico_City',
    },
    output: {
      api_key: 'tmr_probe_account',
      account_id: probeAccountId,
      api_key_id: newId(),
    },
    scopes: [],
    secret: 'tmr_probe_account',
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
      email: `${accountId}@example.test`,
      name,
      country: 'MX',
      timezone: 'America/Mexico_City',
    });
    return {
      output: { conversation_id: newId() },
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

    expect(output).toEqual({ conversation_id: expect.any(String) });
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
          email: `broken-${newId()}@example.test`,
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
        return { output: { conversation_id: newId() }, events: [] };
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(db, command, validInput, ctx, handlers))
      .resolves.toEqual({ conversation_id: expect.any(String) });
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
      email: `${accountId}@example.test`,
      name: 'Existing broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });

    const handlers = {
      [command]: async (tx: Tx) => {
        const createdId = newId();
        await tx.insert(accounts).values({
          id: createdId,
          email: `${createdId}@example.test`,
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
          fail: new CommandError('invalid_input'),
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
    expect((error as CommandError).code).toBe('invalid_input');
    expect(await rowCounts(db)).toEqual({ accounts: 2, outbox: 0 });
    expect(await db.select().from(idempotencyKeys)).toEqual([]);
  });

  it('rolls back the outbox row too when output validation fails after insertion', async () => {
    const handlers = {
      [command]: async (tx: Tx) => {
        const accountId = newId();
        await tx.insert(accounts).values({
          id: accountId,
          email: `${accountId}@example.test`,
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
      email: `${accountId}@example.test`,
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
          email: `${createdId}@example.test`,
          name: 'Idempotent',
          country: 'MX',
          timezone: 'America/Mexico_City',
        });
        return {
          output: { conversation_id: newId() },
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

  it('runs again and replaces the row when the idempotency row is older than 24h', async () => {
    const accountId = newId();
    await db.insert(accounts).values({
      id: accountId,
      email: `${accountId}@example.test`,
      name: 'Existing broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });

    const scopedCtx: CommandContext = { ...ctx, accountId, idempotencyKey: 'idem-expired' };
    const handler = accountHandler('Expired');
    const first = await executeCommand(db, command, validInput, scopedCtx, { [command]: handler });

    await db.update(idempotencyKeys)
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(idempotencyKeys.key, 'idem-expired'));

    const second = await executeCommand(db, command, validInput, scopedCtx, { [command]: handler });

    expect(second).not.toEqual(first);
    expect(await rowCounts(db)).toEqual({ accounts: 3, outbox: 2 });
    const rows = await db.select().from(idempotencyKeys);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ accountId, key: 'idem-expired', command, result: second });
    expect(rows[0]!.createdAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('never stores a one-time api key in idempotency results', async () => {
    const { ctx: ownerCtx } = await createTestAccount(db, {
      scopes: ['apikeys:write', 'leads:read'],
    });

    const issuerCtx: CommandContext = {
      ...ownerCtx,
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
      email: `${accountId}@example.test`,
      name: 'Existing broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    });

    const otherName = 'test.other';
    const allCommands = commands as Record<string, unknown>;
    const access = COMMAND_ACCESS as Record<string, string>;
    allCommands[otherName] = { ...commands[command], name: otherName };
    access[otherName] = 'internal';

    try {
      let otherCalls = 0;
      const handlers = {
        [command]: accountHandler('Conflict'),
        [otherName]: async () => {
          otherCalls += 1;
          return { output: { conversation_id: newId() }, events: [] };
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

  describe('idempotency body check', () => {
    const replyInput = { lead_id: probeAccountId, body: 'Hola' };

    async function replyFixture() {
      const accountId = newId();
      await db.insert(accounts).values({
        id: accountId,
        email: `${accountId}@example.test`,
        name: 'Body broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
      });
      let calls = 0;
      const handlers = {
        'message.reply': async () => {
          calls += 1;
          return { output: { message_id: newId(), conversation_id: newId() }, events: [] };
        },
      } as Partial<Record<CommandName, Handler>>;
      return { accountId, handlers, calls: () => calls };
    }

    it('rejects an api key reusing its key with another body', async () => {
      const { accountId, handlers, calls } = await replyFixture();
      const apiCtx = { ...leadContext(accountId), idempotencyKey: 'body-conflict' };
      await executeCommand(db, 'message.reply', replyInput, apiCtx, handlers);

      await expect(executeCommand(
        db,
        'message.reply',
        { ...replyInput, body: 'Adiós' },
        apiCtx,
        handlers,
      )).rejects.toMatchObject({ code: 'idempotency_conflict' });
      expect(calls()).toBe(1);
      expect(await rowCounts(db)).toEqual({ accounts: 1, outbox: 0 });
    });

    it('treats the same body in another key order as a replay', async () => {
      const { accountId, handlers, calls } = await replyFixture();
      const apiCtx = { ...leadContext(accountId), idempotencyKey: 'body-order' };
      const first = await executeCommand(db, 'message.reply', replyInput, apiCtx, handlers);
      const second = await executeCommand(
        db,
        'message.reply',
        { body: 'Hola', lead_id: probeAccountId },
        apiCtx,
        handlers,
      );

      expect(second).toEqual(first);
      expect(calls()).toBe(1);
    });

    it('replays an assistant retry that carries another body', async () => {
      const { accountId, handlers, calls } = await replyFixture();
      const assistantCtx = {
        ...leadContext(accountId, assistantActor),
        idempotencyKey: 'body-assistant',
      };
      const first = await executeCommand(db, 'message.reply', replyInput, assistantCtx, handlers);
      const second = await executeCommand(
        db,
        'message.reply',
        { ...replyInput, body: 'Otro texto del modelo' },
        assistantCtx,
        handlers,
      );

      expect(second).toEqual(first);
      expect(calls()).toBe(1);
    });
  });

  describe('one-time secrets', () => {
    beforeEach(async () => {
      await db.insert(accounts).values({
        id: probeAccountId,
        email: probeEmail,
        name: 'Probe broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
      });
    });

    it('lists exactly the commands whose output can carry a secret or key', () => {
      expect(commandsWithSecretOutput()).toEqual([
        'account.create',
        'apikey.issue',
        'connection.create',
        'webhook.create',
      ]);
    });

    for (const [name, probe] of Object.entries(oneTimeProbes)) {
      it(`never stores or replays the secret from ${name}`, async () => {
        const secretCtx: CommandContext = {
          accountId: probeAccountId,
          actor: { type: 'operator', id: 'test_runner' },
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

    it('does not persist the real key issued by account.create', async () => {
      const operatorCtx: CommandContext = {
        accountId: probeAccountId,
        actor: { type: 'operator', id: 'test_runner' },
        correlationId: ctx.correlationId,
        idempotencyKey: 'create-once',
      };
      const input = {
        email: 'created-once@example.test',
        name: 'Created once',
        country: 'MX',
        timezone: 'America/Mexico_City',
      };
      const issued = await executeCommand(db, 'account.create', input, operatorCtx) as {
        api_key: string;
      };
      expect(issued.api_key).toMatch(/^tmr_/);

      const stored = await db.select().from(idempotencyKeys);
      expect(stored).toHaveLength(1);
      expect(stored[0]?.result).toBeNull();
      expect(JSON.stringify(stored)).not.toContain(issued.api_key);

      const replay = await executeCommand(db, 'account.create', input, operatorCtx)
        .catch((cause: unknown) => cause);
      expect(replay).toMatchObject({
        code: 'idempotency_conflict',
        message: 'one-time secret cannot be replayed',
      });
    });
  });
});

describe('executeCommand merge race replay', () => {
  const replayCommand: CommandName = 'conversation.listen_set';

  it('replays once and lands on the survivor when the lead id now resolves to another lead', async () => {
    const db = await freshDb();
    const merged = await seedLead(db, { leadPhone: '+525512345901', leadEmail: null });
    const survivor = await seedLead(db, { leadPhone: '+525512345902', leadEmail: null });
    const seen: string[] = [];
    const handlers = {
      [replayCommand]: async (tx: Tx, input: { lead_id: string }, commandCtx: CommandContext) => {
        seen.push(input.lead_id);
        if (seen.length === 1) {
          await leadMergeHandler(tx, {
            lead_id: survivor.leadId,
            merged_lead_id: merged.leadId,
          }, commandCtx);
          return {
            output: { listening: true },
            events: [],
            fail: new CommandError('invalid_input', 'lead not found'),
          };
        }
        return { output: { listening: true }, events: [] };
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(
      db,
      replayCommand,
      { lead_id: merged.leadId, listening: true },
      leadContext(accountA, userActor),
      handlers,
    )).resolves.toEqual({ listening: true });

    expect(seen).toEqual([merged.leadId, survivor.leadId]);
    expect(await db.select().from(leads)).toHaveLength(1);
    expect(await db.select().from(leadMerges)).toEqual([
      expect.objectContaining({ accountId: accountA, mergedLeadId: merged.leadId, leadId: survivor.leadId }),
    ]);
  });

  it('replays once on a foreign-key violation and succeeds', async () => {
    const db = await freshDb();
    const lead = await seedLead(db, { leadPhone: '+525512345903', leadEmail: null });
    let calls = 0;
    const handlers = {
      [replayCommand]: async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new Error('fk'), { cause: { code: '23503' } });
        }
        return { output: { listening: true }, events: [] };
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(
      db,
      replayCommand,
      { lead_id: lead.leadId, listening: true },
      leadContext(accountA, userActor),
      handlers,
    )).resolves.toEqual({ listening: true });
    expect(calls).toBe(2);
  });

  it('does not replay an unrelated lead not found', async () => {
    const db = await freshDb();
    const lead = await seedLead(db, { leadPhone: '+525512345904', leadEmail: null });
    let calls = 0;
    const handlers = {
      [replayCommand]: async () => {
        calls += 1;
        throw new CommandError('invalid_input', 'lead not found');
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(
      db,
      replayCommand,
      { lead_id: lead.leadId, listening: true },
      leadContext(accountA, userActor),
      handlers,
    )).rejects.toMatchObject({ code: 'invalid_input', message: 'lead not found' });
    expect(calls).toBe(1);
  });

  it('replays a foreign-key violation once only', async () => {
    const db = await freshDb();
    const lead = await seedLead(db, { leadPhone: '+525512345905', leadEmail: null });
    let calls = 0;
    const handlers = {
      [replayCommand]: async () => {
        calls += 1;
        throw Object.assign(new Error('fk'), { code: '23503' });
      },
    } satisfies Partial<Record<CommandName, Handler>>;

    await expect(executeCommand(
      db,
      replayCommand,
      { lead_id: lead.leadId, listening: true },
      leadContext(accountA, userActor),
      handlers,
    )).rejects.toMatchObject({ code: '23503', message: 'fk' });
    expect(calls).toBe(2);
  });
});
