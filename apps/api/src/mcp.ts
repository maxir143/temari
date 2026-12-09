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
    if (access === 'public' || access === 'system' || access === 'internal') continue;
    if (!ctx.scopes.includes(access)) continue;
    server.registerTool(name, {
      description: `Temari command ${name}`,
      inputSchema: commands[name].input,
      annotations: { readOnlyHint: false },
    }, async (args: Record<string, unknown>) => {
      try {
        const result = await executeCommand(db, name, args, ctx, handlers);
        return toolResult(result);
      } catch (error) {
        return toolError(error);
      }
    });
  }

  for (const name of Object.keys(queries) as QueryName[]) {
    if (!ctx.scopes.includes(QUERY_ACCESS[name])) continue;
    server.registerTool(name, {
      description: `Temari query ${name}`,
      inputSchema: queries[name].input,
      annotations: { readOnlyHint: true },
    }, async (args: Record<string, unknown>) => {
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
    title: 'Guía de arranque',
    description: 'Orden de configuración de una cuenta nueva y acción humana final.',
  }, (uri) => text(uri.toString(), SETUP_GUIDE));

  for (const [name, resource] of Object.entries(DOMAIN_RESOURCES)) {
    server.registerResource(name, resource.uri, {
      title: resource.title,
      description: resource.description,
    }, (uri) => text(uri.toString(), resource.body));
  }

  return server;
}

const SETUP_GUIDE = `1. Llama setup.start una vez: marca el arranque y es idempotente.
2. Configura el modelo: secret.set con la clave del proveedor y luego model_slot.set con slot "chat".
3. Define horarios con availability.set.
4. Crea un webhook con webhook.create para recibir eventos.
5. Carga el primer lead con lead.ingest o sube un CSV en Importaciones.
6. Pide a una persona que intercambie tu clave de configuración por una permanente en /ajustes/agente; no puedes hacerlo tú.
Consulta setup.status después de cada paso: los pasos se derivan del estado real de la cuenta.`;

const DOMAIN_RESOURCES = {
  'imports-guide': {
    uri: 'temari://imports',
    title: 'Importar leads',
    description: 'CSV y alta de leads',
    body: 'csv_file.upload guarda las filas y csv_file.start las carga con una plantilla de mapeo; lead.ingest crea un lead suelto.',
  },
  'byok-guide': {
    uri: 'temari://byok',
    title: 'Modelo propio',
    description: 'Clave del proveedor y slot de modelo',
    body: 'secret.set guarda la clave cifrada del proveedor; model_slot.set la ata al slot "chat". secret.list y model_slot.list no devuelven la clave.',
  },
  'conversations-guide': {
    uri: 'temari://conversations',
    title: 'Conversaciones',
    description: 'Leads y mensajes',
    body: 'lead.ingest crea el lead, lead.list lo lista, message.reply responde en el canal y lead.messages lee el historial.',
  },
  'schedule-guide': {
    uri: 'temari://schedule',
    title: 'Agenda',
    description: 'Disponibilidad y citas',
    body: 'availability.set define horarios por persona y weekday; appointment.book agenda y appointment.cancel libera el hueco.',
  },
  'webhooks-guide': {
    uri: 'temari://webhooks',
    title: 'Webhooks',
    description: 'Suscripciones y eventos',
    body: 'webhook.create guarda la URL y devuelve el secreto una sola vez; event.list muestra lo entregado y webhook.list lo activo.',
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
