import { queryClient } from '../../lib/query';
import type { ListFilters } from './types';

export const leadKeys = {
  list: (filters: ListFilters) => ['lead.list', filters] as const,
  get: (leadId: string) => ['lead.get', leadId] as const,
  messages: (leadId: string) => ['lead.messages', leadId] as const,
};

export async function invalidateLead(leadId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['lead.list'] }),
    queryClient.invalidateQueries({ queryKey: leadKeys.get(leadId) }),
    queryClient.invalidateQueries({ queryKey: leadKeys.messages(leadId) }),
  ]);
}
