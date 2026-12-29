import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  checkWebhookUrl,
  decryptSecret,
  loadActiveMcpServers,
  type ActiveMcpServer,
  type Db,
  type SecretKey,
} from '@temari/core';
import { jsonSchema, tool, type Tool } from 'ai';
import { Agent, fetch as undiciFetch } from 'undici';
import { createPinnedLookup, type WebhookLookup } from '../webhooks.ts';

export type HostToolsSession = {
  tools: Record<string, Tool>;
  /** Tool names whose MCP definition declared `annotations.readOnlyHint: true`. */
  readOnly: ReadonlySet<string>;
  close(): Promise<void>;
};

export type HostToolsLoaderConfig = {
  db: Db;
  secretsKey?: SecretKey;
  allowPrivate?: boolean;
  fetchImpl?: typeof fetch;
  lookup?: WebhookLookup;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
};

const MAX_TOOL_NAME = 64;
const MAX_DESCRIPTION = 1000;
const MAX_HOST_DATA = 4000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function closeQuietly(client?: Client, agent?: Agent): Promise<void> {
  try {
    await client?.close();
  } catch {
    // A failed connect may leave nothing open; close still never throws.
  }
  try {
    await agent?.close();
  } catch {
    // Same: closing is best-effort cleanup at the end of the run.
  }
}

function toolKey(serverName: string, toolName: string): string {
  return `host_${serverName}__${toolName}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, MAX_TOOL_NAME);
}

type OpenedServer = {
  client: Client;
  agent: Agent;
  tools: Array<[string, Tool, boolean]>;
};

export function createHostToolsLoader(config: HostToolsLoaderConfig) {
  const {
    db, secretsKey, allowPrivate = false,
    connectTimeoutMs = 5000, callTimeoutMs = 10000,
  } = config;
  const networkFetch = (config.fetchImpl ?? undiciFetch) as typeof fetch;
  const lookup = createPinnedLookup({ allowPrivate, lookup: config.lookup });

  async function openServer(server: ActiveMcpServer): Promise<OpenedServer | null> {
    let agent: Agent | undefined;
    let client: Client | undefined;
    try {
      const url = checkWebhookUrl(server.url, { allowPrivate });
      let token: string | null = null;
      if (server.keyCiphertext !== null) {
        if (!secretsKey) throw new Error('missing secrets key');
        token = decryptSecret(server.keyCiphertext, secretsKey);
      }

      agent = new Agent({ connect: { lookup } });
      const serverAgent = agent;
      let deadline: number | null = Date.now() + connectTimeoutMs;
      const hostFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
        const headers = new Headers(init?.headers);
        if (token !== null) headers.set('authorization', `Bearer ${token}`);
        const timeoutMs = deadline === null
          ? callTimeoutMs
          : Math.max(1, deadline - Date.now());
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const signal = init?.signal
          ? AbortSignal.any([init.signal, controller.signal])
          : controller.signal;
        try {
          const requestInit: RequestInit & { dispatcher: Agent } = {
            ...init,
            headers,
            redirect: 'error',
            signal,
            dispatcher: serverAgent,
          };
          return await networkFetch(input, requestInit) as Response;
        } finally {
          clearTimeout(timer);
        }
      };

      client = new Client({ name: 'temari-worker', version: '0.0.0' });
      const serverClient = client;
      const transport = new StreamableHTTPClientTransport(url, { fetch: hostFetch });
      const connectAbort = new AbortController();
      const connectTimer = setTimeout(() => connectAbort.abort(), connectTimeoutMs);
      let listed;
      try {
        listed = await withTimeout((async () => {
          const connectDeadline = Date.now() + connectTimeoutMs;
          await serverClient.connect(transport, {
            signal: connectAbort.signal,
            timeout: connectTimeoutMs,
          });
          const remaining = Math.max(1, connectDeadline - Date.now());
          const result = await serverClient.listTools(undefined, {
            signal: connectAbort.signal,
            timeout: remaining,
          });
          return result.tools;
        })(), connectTimeoutMs);
      } finally {
        clearTimeout(connectTimer);
      }
      deadline = null;

      // shortcut: tools/list on every run, cache per server when latency shows up.
      const allowlist = server.tools === null ? null : new Set(server.tools);
      const entries: Array<[string, Tool, boolean]> = [];
      for (const mcpTool of listed) {
        if (allowlist !== null && !allowlist.has(mcpTool.name)) continue;
        const name = toolKey(server.name, mcpTool.name);
        const description = `[host ${server.name}] ${(mcpTool.description ?? '').slice(0, MAX_DESCRIPTION)}`;
        const readOnly = mcpTool.annotations?.readOnlyHint === true;
        entries.push([name, tool({
          description,
          inputSchema: jsonSchema(mcpTool.inputSchema),
          execute: async (args) => {
            try {
              const result = await withTimeout(serverClient.callTool({
                name: mcpTool.name,
                arguments: (args ?? {}) as Record<string, unknown>,
              }, undefined, { signal: AbortSignal.timeout(callTimeoutMs), timeout: callTimeoutMs }), callTimeoutMs);
              if ('isError' in result && result.isError === true) {
                return { ok: false as const, error: 'host_tool_failed' as const };
              }
              const content = 'content' in result && Array.isArray(result.content)
                ? result.content
                : [];
              const texts = content
                .filter((part): part is { type: 'text'; text: string } =>
                  part.type === 'text' && typeof part.text === 'string')
                .map((part) => part.text);
              let data = texts.join('\n');
              if (data === '' && 'structuredContent' in result
                && result.structuredContent !== undefined) {
                data = JSON.stringify(result.structuredContent);
              }
              return { ok: true as const, host_data: data.slice(0, MAX_HOST_DATA) };
            } catch {
              return { ok: false as const, error: 'host_tool_failed' as const };
            }
          },
        }), readOnly]);
      }
      return { client: serverClient, agent: serverAgent, tools: entries };
    } catch {
      await closeQuietly(client, agent);
      console.log(JSON.stringify({ event: 'mcp.unavailable', mcp_server_id: server.id }));
      return null;
    }
  }

  /** `hostServers`: null = every active server, a list = those names, [] = none (no read, no connection). */
  return async function load(accountId: string, hostServers: string[] | null = null): Promise<HostToolsSession> {
    const servers = hostServers !== null && hostServers.length === 0
      ? []
      : (await loadActiveMcpServers(db, accountId))
        .filter((server) => hostServers === null || hostServers.includes(server.name));
    const opened = (await Promise.all(servers.map((server) => openServer(server))))
      .filter((session): session is OpenedServer => session !== null);
    const tools: Record<string, Tool> = {};
    const readOnly = new Set<string>();
    for (const session of opened) {
      for (const [baseName, modelTool, isReadOnly] of session.tools) {
        let name = baseName;
        let suffix = 1;
        while (name in tools) {
          const discriminator = `_${suffix++}`;
          name = `${baseName.slice(0, MAX_TOOL_NAME - discriminator.length)}${discriminator}`;
        }
        tools[name] = modelTool;
        if (isReadOnly) readOnly.add(name);
      }
    }
    return {
      tools,
      readOnly,
      async close() {
        for (const session of opened) {
          await closeQuietly(session.client, session.agent);
        }
      },
    };
  };
}
