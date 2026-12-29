import { createHash } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { commands, queries, type CommandName, type QueryName } from '@temari/contracts';
import {
  CommandError,
  COMMAND_ACCESS,
  executeCommand,
  executeQuery,
  QUERY_ACCESS,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';

export const MCP_PATH = '/v1/mcp';

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item) ?? 'null').join(',')}]`;
  }
  const object = value as Record<string, unknown>;
  const entries = Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`);
  return `{${entries.join(',')}}`;
}

function idempotencyKey(actorId: string, requestId: unknown, name: string, args: unknown): string {
  const payload = JSON.stringify([actorId, String(requestId), name, canonical(args)]);
  return `mcp:${createHash('sha256').update(payload).digest('hex')}`;
}

/** One server per request: the agent's key is the whole session, so nothing to resume. */
export function createMcpServer(
  db: Db,
  ctx: CommandContext & { scopes: NonNullable<CommandContext['scopes']> },
  handlers?: Partial<Record<CommandName, Handler>>,
): McpServer {
  const server = new McpServer({ name: 'temari', version: '0.0.0' });

  const toolResult = (value: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  });
  const toolError = (error: unknown) => ({
    isError: true,
    content: [{
      type: 'text' as const,
      text: error instanceof CommandError
        ? JSON.stringify({ error: error.code, message: error.message })
        : JSON.stringify({ error: 'internal' }),
    }],
  });

  // Tools are generated from the catalogs; a contract change reaches MCP with no edit here.
  for (const name of Object.keys(commands) as CommandName[]) {
    const access = COMMAND_ACCESS[name];
    if (access === 'system' || access === 'internal' || access === 'operator' || access === 'apikeys:write') continue;
    if (!ctx.scopes.includes(access)) continue;
    server.registerTool(name, {
      description: commands[name].description,
      inputSchema: commands[name].input,
      annotations: { readOnlyHint: false },
    }, async (args: Record<string, unknown>, extra: { requestId: unknown }) => {
      try {
        const callCtx = {
          ...ctx,
          idempotencyKey: idempotencyKey(ctx.actor.id, extra.requestId, name, args),
        };
        const result = await executeCommand(db, name, args, callCtx, handlers);
        return toolResult(result);
      } catch (error) {
        return toolError(error);
      }
    });
  }

  for (const name of Object.keys(queries) as QueryName[]) {
    if (!ctx.scopes.includes(QUERY_ACCESS[name])) continue;
    server.registerTool(name, {
      description: queries[name].description,
      inputSchema: queries[name].input,
      annotations: { readOnlyHint: true },
    }, async (args: Record<string, unknown>, _extra: { requestId: unknown }) => {
      try {
        return toolResult(await executeQuery(db, name, args, ctx));
      } catch (error) {
        return toolError(error);
      }
    });
  }

  const text = (uri: string, body: string) => ({
    contents: [{ uri, mimeType: 'text/markdown', text: body }],
  });

  server.registerResource('setup-guide', 'setup://guide', {
    title: 'Setup guide',
    description: 'Configuration order for a new account, checked against real state.',
  }, (uri) => text(uri.toString(), SETUP_GUIDE));

  for (const [name, resource] of Object.entries(DOMAIN_RESOURCES)) {
    server.registerResource(name, resource.uri, {
      title: resource.title,
      description: resource.description,
    }, (uri) => text(uri.toString(), resource.body));
  }

  return server;
}

const SETUP_GUIDE = `1. Configure the chat model: secret.set with the provider key, then model_slot.set with slot "chat".
2. Set the default hours with availability.set and the overlap limit with account.visit_capacity_set; add named calendars with calendar.set for other hours or timezones.
3. Subscribe to events with webhook.create.
4. Add the first lead with lead.ingest, or upload a CSV with csv_file.upload and load it with csv_file.start.
5. Define agents with assistant_config.create when one account serves more than one use case (see temari://agents).
Check setup.status after each step: its steps are derived from the account's real state.
Keys are issued and rotated by the operator through the HTTP API, outside this session; never ask for or print a key.`;

const DOMAIN_RESOURCES = {
  'imports-guide': {
    uri: 'temari://imports',
    title: 'Import leads',
    description: 'CSV upload and lead ingest',
    body: 'csv_file.upload stores the rows and csv_file.start loads them with a tested mapping; lead.ingest creates a single lead. Use csv_file.test to preview up to 100 rows before loading, csv_mapping.save to store a template, and csv_file.list or import.records to check progress.',
  },
  'byok-guide': {
    uri: 'temari://byok',
    title: 'Bring your own model',
    description: 'Provider key and model slot',
    body: 'secret.set stores the encrypted provider key; model_slot.set binds it to the "chat" slot. secret.list and model_slot.list never return the key; secret.rotate replaces it in place.',
  },
  'conversations-guide': {
    uri: 'temari://conversations',
    title: 'Conversations',
    description: 'Leads and messages',
    body: 'lead.ingest creates the lead, lead.list lists leads, message.reply responds on the lead channel and lead.messages reads the history, with each message version, reply_to and reaction. lead.ingest scope (tags or property) narrows the homes this lead\'s chat may see; scope null clears it. lead.handoff stops the assistant for one lead and lead.assistant_resume returns it. lead.purge erases a lead and its conversation, messages, activities and queued or failed events for a data-deletion request; it cannot be undone. setup.status summarizes what is configured.',
  },
  'agents-guide': {
    uri: 'temari://agents',
    title: 'Agents',
    description: 'Assistant playbooks, settings and chat scope',
    body: 'assistant_config.create saves a version of a playbook\'s settings (replace or add to the active set), assistant_config.overwrite patches one version, assistant_config.set_active picks the versions new conversations use and assistant_config.list compares them. Account settings are the defaults (country, timezone, default calendar, visit capacity, first contact, human reply); an agent setting overrides them (country, language, timezone, calendar, meeting_modes, inventory_tags, host_servers); a chat\'s timezone (lead.ingest) wins over the agent\'s for that lead; a lead\'s scope narrows its chat further. inventory_tags empty means every home; host_servers null means every active server, an empty list none. The agent works 24/7 unless quiet_hours is set: a window holds proactive sends (not replies), with an optional timezone; a calendar\'s hours never hold a message, they only show when a person is back.',
  },
  'schedule-guide': {
    uri: 'temari://schedule',
    title: 'Schedule',
    description: 'Availability and appointments',
    body: 'The default calendar is set by availability.set (weekday hours) and account.visit_capacity_set (overlap, default 1). calendar.set adds named calendars with their own timezone, hours and visit_capacity (up to 20); calendar.delete is refused while an agent uses one or a future visit sits on it. appointment.book takes calendar, mode (in_person by default, or online) and meeting_url (https, online only); optional property_id or property_ref_source + property_ref_id default to the lead anchor. force (api_key or operator) books busy time or a visit outside availability. appointment.update reschedules or edits a scheduled visit by id or ref, keeps its calendar, and runs the same checks when its time or length changes; reminders follow the new time. appointment.cancel by id or ref frees a slot, appointment.list filters by range, status, lead, property or ref, availability.list shows the default calendar and calendar.list the named ones.',
  },
  'webhooks-guide': {
    uri: 'temari://webhooks',
    title: 'Webhooks',
    description: 'Subscriptions and events',
    body: 'webhook.create stores the URL and returns the signing secret once; event.list returns the public event types a subscription can pick, webhook.list shows active subscriptions and webhook.delete stops one. event.failed_list shows events that ran out of retries (type, lane, last error, never the payload); event.retry sends one again.',
  },
} as const;

export async function handleMcpRequest(
  db: Db,
  request: Request,
  ctx: CommandContext & { scopes: NonNullable<CommandContext['scopes']> },
  handlers?: Partial<Record<CommandName, Handler>>,
): Promise<Response> {
  const server = createMcpServer(db, ctx, handlers);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
