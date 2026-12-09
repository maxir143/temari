import { authOtpRequestedV1 } from '@temari/contracts';
import { executeCommand, type Db } from '@temari/core';
import { createTestDb, outbox } from '@temari/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { MCP_PATH } from './mcp.ts';

const json = { 'Content-Type': 'application/json' };
const email = 'mcp_setup_agent@corpfolder.com';
const systemCtx = {
  accountId: null,
  actor: { type: 'system', id: 'test_runner' },
  correlationId: 'mcp_setup',
} as const;

type Signup = { api_key: string; account_id: string };

describe('MCP endpoint', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;
  let key: string;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({ db });

    await executeCommand(db, 'waitlist.join', { email }, systemCtx);
    expect((await app.request('/v1/commands/auth.otp_request', {
      method: 'POST', headers: json, body: JSON.stringify({ email }),
    })).status).toBe(200);
    const events = await db.select().from(outbox);
    const event = events.find((row) => row.type === 'temari.auth.otp_requested.v1');
    const code = authOtpRequestedV1.data.parse(event?.envelope.data).code;
    const verified = await app.request('/v1/commands/auth.otp_verify', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        email,
        code,
        account: { name: 'MCP broker', country: 'MX', timezone: 'America/Mexico_City' },
      }),
    });
    expect(verified.status).toBe(200);
    key = ((await verified.json()) as Signup).api_key;
  });

  const rpc = (body: Record<string, unknown>, apiKey?: string) =>
    app.request(MCP_PATH, {
      method: 'POST',
      headers: {
        ...json,
        Accept: 'application/json, text/event-stream',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(body),
    });

  const initialize = async (): Promise<unknown> => {
    const response = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'temari-test', version: '0.0.0' },
      },
    }, key);
    expect(response.status).toBe(200);
    return response.json();
  };

  it('requires a bearer key', async () => {
    const response = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(response.status).toBe(401);
  });

  it('initializes and lists the generated tools without public or internal ones', async () => {
    const init = (await initialize()) as { result?: { serverInfo?: { name?: string } } };
    expect(init.result?.serverInfo?.name).toBe('temari');

    const listed = (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, key)).json() as Promise<{
      result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] };
    }>;
    const names = (await listed).result.tools.map((tool) => tool.name);
    expect(names).toContain('lead.ingest');
    expect(names).toContain('setup.start');
    expect(names).toContain('setup.status');
    expect(names).toContain('apikey.setup_issue');
    expect(names).not.toContain('auth.otp_request');
    expect(names).not.toContain('lead.assistant_claim');
    expect(names).not.toContain('webhook.fanout');
  });

  it('calls a command as the authenticated key', async () => {
    await initialize();

    const response = await rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'setup.start', arguments: {} },
    }, key);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    expect(body.result.isError).toBeFalsy();
    const output = JSON.parse(body.result.content[0]!.text) as {
      started_at: string;
      already_started: boolean;
    };
    expect(output.already_started).toBe(false);
    expect(new Date(output.started_at).getTime()).not.toBeNaN();
  });

  it('reads the setup guide resource', async () => {
    await initialize();

    const response = await rpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'resources/read',
      params: { uri: 'setup://guide' },
    }, key);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      result: { contents: { uri: string; text: string }[] };
    };
    expect(body.result.contents[0]!.uri).toBe('setup://guide');
    expect(body.result.contents[0]!.text).toContain('setup.status');
    expect(body.result.contents[0]!.text).toContain('/ajustes/agente');
  });
});
