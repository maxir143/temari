import { beforeEach, describe, expect, it } from 'vitest';
import { accountA, accountB, freshDb } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { executeCommand, executeQuery, type CommandContext } from '../index.ts';
import {
  createMcpServerCreateHandler,
  createMcpServerUpdateHandler,
  mcpServerDeleteHandler,
} from './mcp-server.ts';

const secretsKey = `${'a'.repeat(43)}=`;

function context(accountId: string): CommandContext {
  return {
    accountId,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'mcp_server_test',
    scopes: ['connections:write'],
  };
}

function handlersFor(allowPrivate: boolean) {
  return {
    'mcp_server.create': createMcpServerCreateHandler({ secretsKey, allowPrivate }),
    'mcp_server.update': createMcpServerUpdateHandler({ secretsKey, allowPrivate }),
    'mcp_server.delete': mcpServerDeleteHandler,
  };
}

const strict = handlersFor(false);
const lenient = handlersFor(true);

type ListOutput = {
  servers: Array<{
    mcp_server_id: string;
    name: string;
    url: string;
    status: string;
    tools: string[] | null;
    key_last4: string | null;
    updated_at: string;
  }>;
};

const input = {
  name: 'inventario',
  url: 'https://mcp.inmobiliaria-ejemplo.mx/mcp',
};

function list(db: Db, accountId: string): Promise<ListOutput> {
  return executeQuery(db, 'mcp_server.list', {}, context(accountId)) as Promise<ListOutput>;
}

describe('host MCP servers', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('creates a server and lists its fields without ever exposing the key', async () => {
    const key = 'sk-live-secret-1234';
    const created = await executeCommand(db, 'mcp_server.create', {
      ...input,
      key,
    }, context(accountA), strict) as { mcp_server_id: string };

    const listed = await list(db, accountA);
    expect(listed.servers).toEqual([{
      mcp_server_id: created.mcp_server_id,
      name: input.name,
      url: input.url,
      status: 'active',
      tools: null,
      key_last4: '1234',
      updated_at: expect.any(String),
    }]);
    expect(Object.keys(listed.servers[0]!).sort()).toEqual([
      'key_last4',
      'mcp_server_id',
      'name',
      'status',
      'tools',
      'updated_at',
      'url',
    ]);
    expect(JSON.stringify(listed)).not.toContain(key);
    expect(JSON.stringify(listed)).not.toContain('cipher');
  });

  it('updates allowlist, status, key, name and url; rejects an empty update', async () => {
    const created = await executeCommand(db, 'mcp_server.create', input, context(accountA), strict) as { mcp_server_id: string };
    const id = created.mcp_server_id;

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      tools: ['precio', 'disponibilidad'],
    }, context(accountA), strict);
    expect((await list(db, accountA)).servers[0]?.tools).toEqual(['precio', 'disponibilidad']);

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      tools: null,
    }, context(accountA), strict);
    expect((await list(db, accountA)).servers[0]?.tools).toBeNull();

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      status: 'inactive',
    }, context(accountA), strict);
    expect((await list(db, accountA)).servers[0]?.status).toBe('inactive');

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      status: 'active',
    }, context(accountA), strict);
    expect((await list(db, accountA)).servers[0]?.status).toBe('active');

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      key: 'sk-updated-secret-5678',
    }, context(accountA), strict);
    expect((await list(db, accountA)).servers[0]?.key_last4).toBe('5678');

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      key: null,
    }, context(accountA), strict);
    expect((await list(db, accountA)).servers[0]?.key_last4).toBeNull();

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      name: 'calendario',
      url: 'https://calendario.inmobiliaria-ejemplo.mx/mcp',
    }, context(accountA), strict);
    expect((await list(db, accountA)).servers[0]).toMatchObject({
      name: 'calendario',
      url: 'https://calendario.inmobiliaria-ejemplo.mx/mcp',
    });

    await expect(executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
    }, context(accountA), strict)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('deletes a server and reports not_found for missing updates and deletes', async () => {
    const created = await executeCommand(db, 'mcp_server.create', input, context(accountA), strict) as { mcp_server_id: string };

    await expect(executeCommand(db, 'mcp_server.delete', {
      mcp_server_id: created.mcp_server_id,
    }, context(accountA), strict)).resolves.toEqual({ deleted: true });
    expect((await list(db, accountA)).servers).toEqual([]);

    const missing = '018f0000-0000-7000-8000-0000000000ff';
    await expect(executeCommand(db, 'mcp_server.update', {
      mcp_server_id: missing, name: 'fantasma',
    }, context(accountA), strict)).rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'mcp_server.delete', {
      mcp_server_id: missing,
    }, context(accountA), strict)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps servers isolated per account for list, update and delete', async () => {
    const created = await executeCommand(db, 'mcp_server.create', input, context(accountA), strict) as { mcp_server_id: string };

    expect((await list(db, accountB)).servers).toEqual([]);
    await expect(executeCommand(db, 'mcp_server.update', {
      mcp_server_id: created.mcp_server_id, name: 'ajena',
    }, context(accountB), strict)).rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'mcp_server.delete', {
      mcp_server_id: created.mcp_server_id,
    }, context(accountB), strict)).rejects.toMatchObject({ code: 'not_found' });

    await expect(executeCommand(db, 'mcp_server.delete', {
      mcp_server_id: created.mcp_server_id,
    }, context(accountA), strict)).resolves.toEqual({ deleted: true });
  });

  it('refuses blocked URLs unless private URLs are allowed', async () => {
    for (const url of ['http://127.0.0.1/mcp', 'https://10.0.0.5/mcp']) {
      await expect(executeCommand(db, 'mcp_server.create', {
        ...input,
        url,
      }, context(accountA), strict)).rejects.toMatchObject({
        code: 'invalid_input',
        message: 'url_blocked',
      });
    }
    expect((await list(db, accountA)).servers).toEqual([]);

    const created = await executeCommand(db, 'mcp_server.create', {
      ...input,
      url: 'https://mcp.inmobiliaria-ejemplo.mx/mcp',
    }, context(accountA), strict) as { mcp_server_id: string };
    await expect(executeCommand(db, 'mcp_server.update', {
      mcp_server_id: created.mcp_server_id,
      url: 'http://127.0.0.1/mcp',
    }, context(accountA), strict)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'url_blocked',
    });

    const local = await executeCommand(db, 'mcp_server.create', {
      ...input,
      name: 'local',
      url: 'http://127.0.0.1/mcp',
    }, context(accountA), lenient) as { mcp_server_id: string };
    await expect(executeCommand(db, 'mcp_server.update', {
      mcp_server_id: local.mcp_server_id,
      url: 'https://10.0.0.5/mcp',
    }, context(accountA), lenient)).resolves.toEqual({ mcp_server_id: local.mcp_server_id });
    expect((await list(db, accountA)).servers.find((server) => server.name === 'local')?.url)
      .toBe('https://10.0.0.5/mcp');
  });

  it('refuses duplicate names within an account', async () => {
    await executeCommand(db, 'mcp_server.create', input, context(accountA), strict);
    await expect(executeCommand(db, 'mcp_server.create', {
      ...input,
      url: 'https://otro.inmobiliaria-ejemplo.mx/mcp',
    }, context(accountA), strict)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'already_configured',
    });

    const second = await executeCommand(db, 'mcp_server.create', {
      ...input,
      name: 'calendario',
    }, context(accountA), strict) as { mcp_server_id: string };
    await expect(executeCommand(db, 'mcp_server.update', {
      mcp_server_id: second.mcp_server_id,
      name: input.name,
    }, context(accountA), strict)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'already_configured',
    });

    // The same name in another account is fine.
    await expect(executeCommand(db, 'mcp_server.create', input, context(accountB), strict))
      .resolves.toMatchObject({ mcp_server_id: expect.any(String) });
  });

  it('refuses an eleventh server in an account, counting inactive ones', async () => {
    for (let i = 0; i < 10; i += 1) {
      await executeCommand(db, 'mcp_server.create', {
        ...input,
        name: `servidor-${i}`,
      }, context(accountA), strict);
    }
    await expect(executeCommand(db, 'mcp_server.create', {
      ...input,
      name: 'servidor-10',
    }, context(accountA), strict)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'mcp_server_limit',
    });

    const first = (await list(db, accountA)).servers[0]!;
    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: first.mcp_server_id,
      status: 'inactive',
    }, context(accountA), strict);
    await expect(executeCommand(db, 'mcp_server.create', {
      ...input,
      name: 'servidor-10',
    }, context(accountA), strict)).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'mcp_server_limit',
    });
    expect((await list(db, accountA)).servers).toHaveLength(10);
  });

  it('lists servers ordered by name and validates shared input fields', async () => {
    for (const name of ['zona', 'agenda', 'inventario']) {
      await executeCommand(db, 'mcp_server.create', { ...input, name }, context(accountA), strict);
    }
    expect((await list(db, accountA)).servers.map((server) => server.name))
      .toEqual(['agenda', 'inventario', 'zona']);

    for (const bad of [
      { ...input, name: '   ' },
      { ...input, name: 'con espacio' },
      { ...input, key: 'short' },
      { ...input, key: 'has space inside' },
      { ...input, tools: [] },
      { ...input, tools: ['precio', 'precio'] },
      { ...input, tools: ['x'.repeat(65)] },
    ]) {
      await expect(executeCommand(db, 'mcp_server.create', bad, context(accountA), strict))
        .rejects.toMatchObject({ code: 'invalid_input' });
    }
  });
});
