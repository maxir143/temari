import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  createDefaultHandlers,
  executeCommand,
  type CommandContext,
  type Db,
} from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import type { Tool } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { createHostToolsLoader } from './host-mcp.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';

type FakeToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

type FakeTool = () => FakeToolResult | never;

type FakeHostOptions = {
  tools?: Record<string, FakeTool>;
  toolOptions?: Record<string, { annotations?: { readOnlyHint?: boolean } }>;
  neverAnswer?: boolean;
};

type FakeHost = {
  url: string;
  requests: Array<{ authorization?: string; method?: string }>;
  close(): Promise<void>;
};

const defaultTools: Record<string, FakeTool> = {
  precio_actual: () => ({
    content: [{ type: 'text', text: 'precio: 2500000 MXN' }],
  }),
  agenda_host: () => ({
    content: [{ type: 'text', text: 'agenda: libre el lunes' }],
  }),
};

const openHosts: FakeHost[] = [];

function startFakeHost(options: FakeHostOptions = {}): Promise<FakeHost> {
  const tools = options.tools ?? defaultTools;
  const requests: Array<{ authorization?: string; method?: string }> = [];
  const server: Server = createServer(async (req, res) => {
    requests.push({ authorization: req.headers.authorization, method: req.method });
    if (options.neverAnswer) return;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        headers.set(key, Array.isArray(value) ? value.join(',') : value);
      }
      const port = (server.address() as AddressInfo).port;
      const request = new Request(`http://127.0.0.1:${port}${req.url ?? '/'}`, {
        method: req.method ?? 'GET',
        headers,
        ...(body.length > 0 ? { body } : {}),
      });

      const mcp = new McpServer({ name: 'fake-host', version: '0.0.0' });
      for (const [name, run] of Object.entries(tools)) {
        mcp.registerTool(name, {
          description: `Herramienta ${name}`,
          inputSchema: z.object({}),
          ...(options.toolOptions?.[name] ?? {}),
        }, async () => run());
      }
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp.connect(transport);
      try {
        const response = await transport.handleRequest(request);
        res.statusCode = response.status;
        response.headers.forEach((value, key) => res.setHeader(key, value));
        res.end(Buffer.from(await response.arrayBuffer()));
      } finally {
        await mcp.close();
      }
    } catch (error) {
      res.statusCode = 500;
      res.end(String(error));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      const host: FakeHost = {
        url: `http://127.0.0.1:${port}/mcp`,
        requests,
        async close() {
          server.closeAllConnections();
          await new Promise<void>((done) => server.close(() => done()));
        },
      };
      openHosts.push(host);
      resolve(host);
    });
  });
}

async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}/mcp`;
}

const secretsKey = Buffer.alloc(32, 7);

function context(): CommandContext {
  return {
    accountId: ACCOUNT,
    actor: { type: 'api_key', id: 'test_key' },
    scopes: ['connections:write'],
    correlationId: 'mcp_host_test',
  };
}

function handlers() {
  return createDefaultHandlers({ secretsKey, allowPrivateWebhook: true });
}

let db: Db;

beforeEach(async () => {
  db = await createTestDb();
  await db.insert(schema.accounts).values({
    id: ACCOUNT, email: 'test-broker@example.test', name: 'Test broker',
    country: 'MX', timezone: 'America/Mexico_City',
  });
});

afterEach(async () => {
  for (const host of openHosts.splice(0)) await host.close();
  vi.restoreAllMocks();
});

async function registerServer(
  name: string,
  url: string,
  options: { key?: string; tools?: string[] } = {},
): Promise<string> {
  const output = await executeCommand(db, 'mcp_server.create', {
    name,
    url,
    ...(options.key === undefined ? {} : { key: options.key }),
    ...(options.tools === undefined ? {} : { tools: options.tools }),
  }, context(), handlers()) as { mcp_server_id: string };
  return output.mcp_server_id;
}

async function executeTool(
  modelTool: Tool | undefined,
  input: Record<string, unknown>,
): Promise<unknown> {
  if (!modelTool?.execute) throw new Error('tool does not expose execute');
  return modelTool.execute(input, { toolCallId: 'call_1', messages: [], context: {} });
}

describe('host MCP tools loader', () => {
  it('exposes all tools with host_ names and returns server text as host_data', async () => {
    const host = await startFakeHost();
    await registerServer('inventario', host.url);
    const load = createHostToolsLoader({ db, secretsKey, allowPrivate: true });
    const session = await load(ACCOUNT);
    try {
      expect(Object.keys(session.tools).sort()).toEqual([
        'host_inventario__agenda_host',
        'host_inventario__precio_actual',
      ]);
      expect(await executeTool(session.tools.host_inventario__precio_actual, {}))
        .toEqual({ ok: true, host_data: 'precio: 2500000 MXN' });
    } finally {
      await session.close();
    }
  });

  it('host_servers keeps only the listed servers, and [] connects to none', async () => {
    const host = await startFakeHost();
    await registerServer('inventario', host.url);
    const fetchSpy = vi.fn((input: string | URL, init?: RequestInit) =>
      undiciFetch(input as string, init as never));
    const load = createHostToolsLoader({
      db, secretsKey, allowPrivate: true, fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const named = await load(ACCOUNT, ['inventario']);
    try {
      expect(Object.keys(named.tools).sort()).toEqual([
        'host_inventario__agenda_host',
        'host_inventario__precio_actual',
      ]);
    } finally {
      await named.close();
    }

    const other = await load(ACCOUNT, ['otro']);
    expect(other.tools).toEqual({});
    await other.close();

    fetchSpy.mockClear();
    const none = await load(ACCOUNT, []);
    expect(none.tools).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
    await none.close();
  });

  it('carries the MCP readOnlyHint annotation for host tools', async () => {
    const host = await startFakeHost({
      toolOptions: {
        precio_actual: { annotations: { readOnlyHint: true } },
      },
    });
    await registerServer('inventario', host.url);
    const load = createHostToolsLoader({ db, secretsKey, allowPrivate: true });
    const session = await load(ACCOUNT);
    try {
      expect([...session.readOnly]).toEqual(['host_inventario__precio_actual']);
      expect(session.readOnly.has('host_inventario__agenda_host')).toBe(false);
    } finally {
      await session.close();
    }
  });

  it('exposes only allowlisted tools and nothing from an inactive server', async () => {
    const host = await startFakeHost();
    const id = await registerServer('inventario', host.url, {
      tools: ['precio_actual', 'no_existe'],
    });
    const load = createHostToolsLoader({ db, secretsKey, allowPrivate: true });
    const session = await load(ACCOUNT);
    try {
      expect(Object.keys(session.tools)).toEqual(['host_inventario__precio_actual']);
    } finally {
      await session.close();
    }

    await executeCommand(db, 'mcp_server.update', {
      mcp_server_id: id,
      status: 'inactive',
    }, context(), handlers());
    const loadInactive = createHostToolsLoader({ db, secretsKey, allowPrivate: true });
    const inactive = await loadInactive(ACCOUNT);
    try {
      expect(inactive.tools).toEqual({});
    } finally {
      await inactive.close();
    }
  });

  it('sends the bearer key and omits Authorization when no key exists', async () => {
    const keyed = await startFakeHost();
    const plain = await startFakeHost();
    await registerServer('con_clave', keyed.url, { key: 'sk-live-secret-1234' });
    await registerServer('sin_clave', plain.url);
    const load = createHostToolsLoader({ db, secretsKey, allowPrivate: true });
    const session = await load(ACCOUNT);
    try {
      expect(keyed.requests.length).toBeGreaterThan(0);
      expect(keyed.requests.every((request) =>
        request.authorization === 'Bearer sk-live-secret-1234')).toBe(true);
      expect(plain.requests.length).toBeGreaterThan(0);
      expect(plain.requests.every((request) => request.authorization === undefined)).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('skips a dead URL and a hanging server while other servers still load', async () => {
    const good = await startFakeHost();
    const hanging = await startFakeHost({ neverAnswer: true });
    const deadUrl = await closedPortUrl();
    const deadId = await registerServer('muerto', deadUrl);
    const hangingId = await registerServer('lento', hanging.url);
    await registerServer('bueno', good.url);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const load = createHostToolsLoader({
      db, secretsKey, allowPrivate: true, connectTimeoutMs: 500,
    });
    const session = await load(ACCOUNT);
    try {
      expect(Object.keys(session.tools).sort()).toEqual([
        'host_bueno__agenda_host',
        'host_bueno__precio_actual',
      ]);
      const unavailable = log.mock.calls
        .map((args) => args[0])
        .filter((line): line is string =>
          typeof line === 'string' && line.includes('mcp.unavailable'))
        .map((line) => JSON.parse(line) as { event: string; mcp_server_id: string });
      expect(unavailable.map((line) => line.mcp_server_id).sort())
        .toEqual([deadId, hangingId].sort());
      for (const line of unavailable) {
        expect(line).toEqual({ event: 'mcp.unavailable', mcp_server_id: line.mcp_server_id });
      }
      const logged = log.mock.calls.flat().join(' ');
      expect(logged).not.toContain(deadUrl);
      expect(logged).not.toContain(hanging.url);
    } finally {
      await session.close();
    }
  });

  it('wraps isError and thrown tools as host_tool_failed and truncates long output', async () => {
    const host = await startFakeHost({
      tools: {
        precio_actual: () => ({
          isError: true,
          content: [{ type: 'text', text: 'sin stock' }],
        }),
        agenda_host: () => {
          throw new Error('boom');
        },
        largo: () => ({
          content: [{ type: 'text', text: 'x'.repeat(5000) }],
        }),
      },
    });
    await registerServer('inventario', host.url);
    const load = createHostToolsLoader({ db, secretsKey, allowPrivate: true });
    const session = await load(ACCOUNT);
    try {
      expect(await executeTool(session.tools.host_inventario__precio_actual, {}))
        .toEqual({ ok: false, error: 'host_tool_failed' });
      expect(await executeTool(session.tools.host_inventario__agenda_host, {}))
        .toEqual({ ok: false, error: 'host_tool_failed' });
      const long = await executeTool(session.tools.host_inventario__largo, {});
      expect(long).toEqual({ ok: true, host_data: 'x'.repeat(4000) });
    } finally {
      await session.close();
    }
  });

  it('keeps both tools when cut-down host tool keys collide', async () => {
    const serverName = 'a'.repeat(40);
    const firstTool = `${'x'.repeat(17)}1`;
    const secondTool = `${'x'.repeat(17)}2`;
    const host = await startFakeHost({
      tools: {
        [firstTool]: () => ({ content: [{ type: 'text', text: 'primero' }] }),
        [secondTool]: () => ({ content: [{ type: 'text', text: 'segundo' }] }),
      },
    });
    await registerServer(serverName, host.url);
    const load = createHostToolsLoader({ db, secretsKey, allowPrivate: true });
    const session = await load(ACCOUNT);
    try {
      const plainName = `host_${serverName}__${'x'.repeat(17)}`;
      expect(plainName).toHaveLength(64);
      const keys = Object.keys(session.tools);
      expect(keys).toHaveLength(2);
      expect(keys).toContain(plainName);
      const suffixed = keys.find((key) => key !== plainName);
      expect(suffixed?.endsWith('_1')).toBe(true);
      expect(suffixed?.length).toBeLessThanOrEqual(64);
      for (const key of keys) {
        const result = await executeTool(session.tools[key], {}) as {
          ok: boolean;
          host_data: unknown;
        };
        expect(result.ok).toBe(true);
        expect(typeof result.host_data).toBe('string');
      }
    } finally {
      await session.close();
    }
  });

  it('skips a loopback server when allowPrivate is false', async () => {
    const host = await startFakeHost();
    await registerServer('inventario', host.url);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const load = createHostToolsLoader({ db, secretsKey, allowPrivate: false });
    const session = await load(ACCOUNT);
    try {
      expect(session.tools).toEqual({});
      expect(host.requests).toEqual([]);
    } finally {
      await session.close();
    }
  });
});
