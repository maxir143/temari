import { commands, queries } from '@temari/contracts';
import { type Db } from '@temari/core';
import { createTestAccount, createTestDb, schema } from '@temari/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { MCP_PATH } from './mcp.ts';

const json = { 'Content-Type': 'application/json' };

describe('MCP endpoint', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;
  let key: string;

  beforeEach(async () => {
    db = await createTestDb();
    app = createApp({ db });

    key = (await createTestAccount(db, { name: 'MCP broker' })).apiKey;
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

  const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
    const response = await rpc({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }, key);
    expect(response.status).toBe(200);
    return response.json() as Promise<{
      result?: { isError?: boolean; content: { text: string }[] };
    }>;
  };

  it('requires a bearer key', async () => {
    const response = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(response.status).toBe(401);
  });

  it('initializes and lists the generated tools without operator, internal or key-lifecycle ones', async () => {
    const init = (await initialize()) as { result?: { serverInfo?: { name?: string } } };
    expect(init.result?.serverInfo?.name).toBe('temari');

    const listed = (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, key)).json() as Promise<{
      result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] };
    }>;
    const names = (await listed).result.tools.map((tool) => tool.name);
    expect(names).toContain('lead.ingest');
    expect(names).toContain('setup.status');
    expect(names).toContain('account.me');
    expect(names).not.toContain('auth.otp_request');
    expect(names).not.toContain('waitlist.join');
    expect(names).not.toContain('account.create');
    expect(names).not.toContain('apikey.issue');
    expect(names).not.toContain('apikey.revoke');
    expect(names).not.toContain('lead.assistant_claim');
    expect(names).not.toContain('webhook.fanout');
  });

  it('uses the contract description for every tool and never mentions Temari', async () => {
    await initialize();
    const response = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, key);
    const body = await response.json() as {
      result: { tools: { name: string; description?: string }[] };
    };
    for (const tool of body.result.tools) {
      const contract = (commands as Record<string, { description: string }>)[tool.name]
        ?? (queries as Record<string, { description: string }>)[tool.name];
      expect(contract, tool.name).toBeDefined();
      expect(tool.description, tool.name).toBe(contract!.description);
      expect(tool.description, tool.name).not.toContain('Temari');
    }
  });

  it('calls a command as the authenticated key', async () => {
    await initialize();

    const body = await callTool(3, 'lead.ingest', {
      name: 'Ana',
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    });
    expect(body.result?.isError).toBeFalsy();
    const output = JSON.parse(body.result!.content[0]!.text) as { lead_id: string; created: boolean };
    expect(output.created).toBe(true);
    expect(output.lead_id).toEqual(expect.any(String));
  });

  it('creates one lead for two tools/call requests with the same JSON-RPC id and args', async () => {
    await initialize();
    const args = {
      name: 'Ana',
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    };

    const first = await callTool(10, 'lead.ingest', args);
    const second = await callTool(10, 'lead.ingest', args);

    expect(first.result?.isError).toBeFalsy();
    expect(second.result?.isError).toBeFalsy();
    expect(second.result!.content[0]!.text).toBe(first.result!.content[0]!.text);
    expect(JSON.parse(first.result!.content[0]!.text)).toMatchObject({ created: true });
    expect(await db.select().from(schema.leads)).toHaveLength(1);
  });

  it('creates two leads for the same JSON-RPC id with different args', async () => {
    await initialize();

    const first = await callTool(11, 'lead.ingest', {
      name: 'Ana',
      contacts: [{ kind: 'phone', value: '55 1234 5678' }],
      source: 'api',
    });
    const second = await callTool(11, 'lead.ingest', {
      name: 'Luis',
      contacts: [{ kind: 'phone', value: '55 8765 4321' }],
      source: 'api',
    });

    const firstOutput = JSON.parse(first.result!.content[0]!.text) as { lead_id: string; created: boolean };
    const secondOutput = JSON.parse(second.result!.content[0]!.text) as { lead_id: string; created: boolean };
    expect(firstOutput.created).toBe(true);
    expect(secondOutput.created).toBe(true);
    expect(firstOutput.lead_id).not.toBe(secondOutput.lead_id);
    expect(await db.select().from(schema.leads)).toHaveLength(2);
  });

  it('accepts a csv_file.upload tool call between 1 MB and 6 MB', async () => {
    await initialize();

    const response = await rpc({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'csv_file.upload',
        arguments: {
          name: 'big.csv',
          category: 'lead',
          csv: 'a'.repeat(1_500_000),
        },
      },
    }, key);
    expect(response.status).toBe(200);
    const body = await response.json() as { result?: { isError?: boolean; content: { text: string }[] } };
    expect(body.result?.isError).toBeFalsy();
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
    const guide = body.result.contents[0]!.text;
    expect(guide).toContain('setup.status');
    expect(guide).toContain('secret.set');
    expect(guide).toContain('model_slot.set');
    expect(guide).toContain('availability.set');
    expect(guide).toContain('account.visit_capacity_set');
    expect(guide).toContain('webhook.create');
    expect(guide).toContain('lead.ingest');
    expect(guide).toContain('csv_file.upload');
    expect(guide).toContain('csv_file.start');
    expect(guide).toContain('never ask for or print a key');
    expect(guide).not.toContain('setup.start');
    expect(guide).not.toContain('/ajustes/agente');
  });

  it('keeps resource titles and text free of panel or product references', async () => {
    await initialize();

    const listedResponse = await rpc({ jsonrpc: '2.0', id: 13, method: 'resources/list' }, key);
    expect(listedResponse.status).toBe(200);
    const listed = await listedResponse.json() as {
      result: { resources: { uri: string }[] };
    };
    const texts = [JSON.stringify(listed)];
    for (const resource of listed.result.resources) {
      const response = await rpc({
        jsonrpc: '2.0',
        id: 14,
        method: 'resources/read',
        params: { uri: resource.uri },
      }, key);
      expect(response.status).toBe(200);
      const body = await response.json() as { result: { contents: { text: string }[] } };
      texts.push(body.result.contents.map((content) => content.text).join('\n'));
    }
    const all = texts.join('\n');
    expect(all).not.toContain('/ajustes');
    expect(all).not.toContain('panel');
    expect(all).not.toContain('Temari');
  });
});
