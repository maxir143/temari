import { ApiError, query } from '../../lib/api';

export const settingsKeys = {
  account: ['account', 'me'] as const,
  connections: ['settings', 'connections'] as const,
  availability: (userId?: string) => ['settings', 'availability', userId ?? 'none'] as const,
  secrets: ['settings', 'secrets'] as const,
  modelSlots: ['settings', 'model-slots'] as const,
  webhooks: ['settings', 'webhooks'] as const,
  eventTypes: ['settings', 'event-types'] as const,
  agentKeys: ['settings', 'agent-keys'] as const,
  setupStatus: ['settings', 'setup-status'] as const,
  blockedRecords: ['import', 'records', 'blocked'] as const,
};

export const fetchConnections = () => query('connection.list', {});
export const fetchWebhooks = () => query('webhook.list', {});
export const fetchEventTypes = () => query('event.list', {});
export const fetchBlockedRecords = () => query('import.records', { status: 'blocked' });

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'forbidden';
}

/** Server messages are intentionally opaque; show a safe Spanish explanation. */
export function friendlyError(error: unknown, fallback: string): string {
  if (isForbidden(error)) return 'No tienes permiso para realizar esta acción.';
  return fallback;
}
