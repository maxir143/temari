import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { query } from '../../lib/api';
import { leadKeys, type MessageFilters } from './keys';

const PAGE_SIZE = 50;

export function useLeadMessages(
  leadId: string,
  filters: MessageFilters = {},
  enabled = true,
) {
  const result = useInfiniteQuery({
    // Filters live in the key: changing one refetches from page 1.
    queryKey: leadKeys.messages(leadId, filters),
    queryFn: ({ pageParam }) => query('lead.messages', {
      lead_id: leadId,
      cursor: pageParam,
      limit: PAGE_SIZE,
      ...filters,
    }),
    enabled,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: () => (document.visibilityState === 'visible' ? 5_000 : false),
  });

  // The API pages newest first; the timeline reads oldest at top.
  const messages = useMemo(
    () => [...(result.data?.pages ?? [])].reverse()
      .flatMap((page) => [...page.messages].reverse()),
    [result.data],
  );
  const conversations = result.data?.pages[0]?.conversations ?? [];

  return { ...result, messages, conversations };
}
