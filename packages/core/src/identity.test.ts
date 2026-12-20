import { apikeyIssue, EventEnvelope, Scope } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from './db/client.ts';
import { apiKeys, outbox } from './db/schema.ts';
import { CommandError } from './errors.ts';
import {
  apiKeyCanConnect,
  authenticateApiKey,
  resolveAccount,
} from './identity.ts';
import { newId } from './ids.ts';
import { executeCommand, type CommandContext } from './pipeline.ts';
import { executeQuery } from './queries/pipeline.ts';
import { createTestAccount, createTestDb } from './testing.ts';

const systemCtx: CommandContext = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'cmd_test_correlation',
};

const operatorCtx: CommandContext = {
  accountId: null,
  actor: { type: 'operator', id: 'operator' },
  correlationId: 'cmd_test_correlation',
};

type CreateOutput = { account_id: string; api_key: string; api_key_id: string };
type IssueOutput = { api_key_id: string; api_key: string; prefix: string };

function errorCode(error: unknown): string | undefined {
  return error instanceof CommandError ? error.code : undefined;
}

describe('identity', () => {
  let db: Db;

  beforeEach(async () => {
    db = await createTestDb();
  });

  it('creates an account as operator with an owner key carrying all scopes', async () => {
    const result = await executeCommand(db, 'account.create', {
      email: 'owner@example.test',
      name: 'Owner broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    }, operatorCtx) as CreateOutput;

    expect(result.account_id).toEqual(expect.any(String));
    expect(result.api_key_id).toEqual(expect.any(String));
    expect(result.api_key.startsWith('tmr_')).toBe(true);

    const auth = await authenticateApiKey(db, result.api_key);
    expect(auth).toMatchObject({
      accountId: result.account_id,
      actor: { type: 'api_key', id: result.api_key_id },
    });
    expect(auth?.scopes).toEqual([...Scope.options]);

    const events = await db.select().from(outbox);
    expect(events).toHaveLength(1);
    const accountEvent = events.find((row) => row.type === 'temari.account.created.v1');
    expect(accountEvent?.accountId).toBe(result.account_id);
    expect(EventEnvelope.parse(accountEvent?.envelope).subject).toMatch(/^account\//);
    expect(accountEvent?.envelope.data).toMatchObject({
      account_id: result.account_id,
      name: 'Owner broker',
      country: 'MX',
    });
  });

  it('rejects a duplicate email in any case with conflict', async () => {
    const input = {
      email: 'repeat@example.test',
      name: 'Repeat broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    };
    await executeCommand(db, 'account.create', input, operatorCtx);

    const error = await executeCommand(db, 'account.create', {
      ...input,
      email: 'REPEAT@Example.Test',
    }, operatorCtx).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('conflict');
    expect((error as CommandError).message).toBe('account_exists');
  });

  it('forbids account.create for an api_key actor', async () => {
    const { ctx } = await createTestAccount(db);
    const error = await executeCommand(db, 'account.create', {
      email: 'blocked@example.test',
      name: 'Blocked broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    }, ctx).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('forbidden');
  });

  it('lets an operator with accountId run a scoped command', async () => {
    const { accountId } = await createTestAccount(db);
    const result = await executeCommand(db, 'lead.ingest', {
      contacts: [{ kind: 'phone', value: '+525512345678' }],
      source: 'manual',
    }, {
      accountId,
      actor: { type: 'operator', id: 'operator' },
      correlationId: 'cmd_test_correlation',
    }) as { lead_id: string };
    expect(result.lead_id).toEqual(expect.any(String));
  });

  it('never lets an operator run an internal command', async () => {
    const { accountId } = await createTestAccount(db);
    const error = await executeCommand(db, 'conversation.ensure', {
      lead_id: newId(),
    }, {
      accountId,
      actor: { type: 'operator', id: 'operator' },
      correlationId: 'cmd_test_correlation',
    }).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('forbidden');
  });

  it('enforces key scopes, revocation and apikey.issue subset of caller scopes', async () => {
    const created = await executeCommand(db, 'account.create', {
      email: 'keys@example.test',
      name: 'Keys broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    }, operatorCtx) as CreateOutput;
    const auth = await authenticateApiKey(db, created.api_key);
    const ownerCtx: CommandContext = {
      accountId: created.account_id,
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
      accountId: created.account_id,
      scopes: ['leads:read', 'connections:write'],
    });

    expect(
      await executeCommand(db, 'apikey.revoke', { api_key_id: issued.api_key_id }, ownerCtx),
    ).toEqual({ revoked: true });
    expect(await authenticateApiKey(db, issued.api_key)).toBeNull();
  });

  it('resolves an account by email in any case and by id, null when unknown', async () => {
    const { accountId } = await createTestAccount(db, { email: 'resolve@example.test' });
    expect(await resolveAccount(db, 'resolve@example.test')).toBe(accountId);
    expect(await resolveAccount(db, ' RESOLVE@Example.Test ')).toBe(accountId);
    expect(await resolveAccount(db, accountId)).toBe(accountId);
    expect(await resolveAccount(db, 'missing@example.test')).toBeNull();
    expect(await resolveAccount(db, newId())).toBeNull();
  });

  it('account.me returns the account email and no user or role', async () => {
    const { accountId, ctx } = await createTestAccount(db, {
      email: 'me@example.test',
      name: 'Me broker',
    });
    const me = await executeQuery(db, 'account.me', {}, {
      ...ctx,
      scopes: ['leads:read'],
    }) as { account: Record<string, unknown>; scopes: string[] };
    expect(me.account).toMatchObject({
      id: accountId,
      email: 'me@example.test',
      name: 'Me broker',
    });
    expect(me).not.toHaveProperty('user');
    expect(me).not.toHaveProperty('role');
    expect(me.scopes).toEqual(['leads:read']);
  });

  it('apiKeyCanConnect applies the authentication lookup to account and revocation', async () => {
    const signed = await createTestAccount(db, { email: 'selma@example.test' });
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.accountId, signed.accountId));
    expect(key).toBeDefined();
    expect(await apiKeyCanConnect(db, key!.id, signed.accountId)).toBe(true);
    expect(await apiKeyCanConnect(db, key!.id, newId())).toBe(false);
    expect(await apiKeyCanConnect(db, newId(), signed.accountId)).toBe(false);

    const ctx: CommandContext = {
      accountId: signed.accountId,
      actor: { type: 'api_key', id: signed.keyId },
      correlationId: 'cmd_test_correlation',
      scopes: signed.ctx.scopes,
    };
    const readonly = (await executeCommand(
      db, 'apikey.issue', { name: 'Readonly', scopes: ['leads:read'] }, ctx,
    )) as IssueOutput;
    expect(await apiKeyCanConnect(db, readonly.api_key_id, signed.accountId)).toBe(false);

    const toRevoke = (await executeCommand(
      db, 'apikey.issue', { name: 'Revoked', scopes: ['connections:write'] }, ctx,
    )) as IssueOutput;
    await executeCommand(db, 'apikey.revoke', { api_key_id: toRevoke.api_key_id }, ctx);
    expect(await apiKeyCanConnect(db, toRevoke.api_key_id, signed.accountId)).toBe(false);

    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, key!.id));
    expect(await apiKeyCanConnect(db, key!.id, signed.accountId)).toBe(false);
    expect(await authenticateApiKey(db, signed.apiKey)).toBeNull();
  });

  it('refuses to revoke another account key', async () => {
    const first = await createTestAccount(db, { email: 'kevin60@example.test' });
    const second = await createTestAccount(db, { email: 'lola.hilll78@example.test' });
    const [key] = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.accountId, second.accountId));

    const error = await executeCommand(
      db,
      'apikey.revoke',
      { api_key_id: key!.id },
      first.ctx,
    ).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('forbidden');
    expect((await authenticateApiKey(db, second.apiKey))?.actor.id).toEqual(expect.any(String));
  });

  it('treats an expired key as inactive', async () => {
    const signed = await createTestAccount(db, { email: 'Kolby_Goldner28@example.test' });
    await db.update(apiKeys).set({ expiresAt: new Date(Date.now() - 60_000) });

    expect(await authenticateApiKey(db, signed.apiKey)).toBeNull();
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.accountId, signed.accountId));
    expect(await apiKeyCanConnect(db, key!.id, signed.accountId)).toBe(false);
  });

  it('does not print API keys to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    try {
      const created = await executeCommand(db, 'account.create', {
        email: 'quiet@example.test',
        name: 'Quiet broker',
        country: 'MX',
        timezone: 'America/Mexico_City',
      }, operatorCtx) as CreateOutput;
      const auth = await authenticateApiKey(db, created.api_key);
      const ctx: CommandContext = {
        accountId: created.account_id,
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
      for (const secret of [created.api_key, issued.api_key]) {
        expect(output).not.toContain(secret);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe('scope names', () => {
    it('accepts webhooks:write as a named scope and rejects unknown scope names', () => {
      expect(Scope.options).toContain('webhooks:write');
      expect(apikeyIssue.input.parse({ name: 'key', scopes: ['webhooks:write'] }))
        .toMatchObject({ scopes: ['webhooks:write'] });
      expect(() => apikeyIssue.input.parse({ name: 'key', scopes: ['webhooks:root'] })).toThrow();
    });
  });

  it('system actor still has access to system commands', async () => {
    const error = await executeCommand(db, 'account.create', {
      email: 'sys@example.test',
      name: 'Sys broker',
      country: 'MX',
      timezone: 'America/Mexico_City',
    }, systemCtx).catch((cause: unknown) => cause);
    expect(errorCode(error)).toBe('forbidden');
  });
});
