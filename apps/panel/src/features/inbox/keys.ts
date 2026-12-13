import type { MessageChannel } from '@temari/contracts';
import { queryClient } from '../../lib/query';
import type { ListFilters } from './types';

export type MessageFilters = { channel?: MessageChannel; search?: string };

export const leadKeys = {
  list: (filters: ListFilters) => ['lead.list', filters] as const,
  get: (leadId: string) => ['lead.get', leadId] as const,
  messages: (leadId: string, filters: MessageFilters = {}) =>
    ['lead.messages', leadId, filters] as const,
};

export async function invalidateLead(leadId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['lead.list'] }),
    queryClient.invalidateQueries({ queryKey: leadKeys.get(leadId) }),
    // Prefix match on purpose: drops every filter variant of the thread.
    queryClient.invalidateQueries({ queryKey: ['lead.messages', leadId] }),
  ]);
}
