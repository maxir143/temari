import type { KnowledgeTopic } from '@temari/contracts';
import { ApiError, query } from '../../lib/api';

export const settingsKeys = {
  account: ['account', 'me'] as const,
  connections: ['settings', 'connections'] as const,
  availability: ['settings', 'availability'] as const,
  secrets: ['settings', 'secrets'] as const,
  modelSlots: ['settings', 'model-slots'] as const,
  webhooks: ['settings', 'webhooks'] as const,
  eventTypes: ['settings', 'event-types'] as const,
  agentKeys: ['settings', 'agent-keys'] as const,
  mcpServers: ['settings', 'mcp-servers'] as const,
  propertiesAny: ['settings', 'properties-any'] as const,
  assistantConfigs: ['settings', 'assistant-configs'] as const,
  setupStatus: ['settings', 'setup-status'] as const,
  blockedRecords: ['import', 'records', 'blocked'] as const,
  knowledge: ['knowledge', 'list'] as const,
  usage: (from: string, to: string) => ['settings', 'usage', from, to] as const,
};

export const fetchConnections = () => query('connection.list', {});
export const fetchWebhooks = () => query('webhook.list', {});
export const fetchMcpServers = () => query('mcp_server.list', {});
export const fetchEventTypes = () => query('event.list', {});
export const fetchKnowledge = (cursor?: string, topic?: KnowledgeTopic) =>
  query('knowledge.list', {
    ...(cursor ? { cursor } : {}),
    ...(topic ? { topic } : {}),
  });

export const fetchBlockedRecords = (cursor?: { updated_at: string; id: string }) =>
  query('import.records', {
    status: 'blocked',
    ...(cursor
      ? { before_updated_at: cursor.updated_at, before_id: cursor.id }
      : {}),
  });

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'forbidden';
}

/** Server messages are intentionally opaque; show a safe Spanish explanation. */
export function friendlyError(error: unknown, fallback: string): string {
  if (isForbidden(error)) return 'No tienes permiso para realizar esta acción.';
  return fallback;
}
