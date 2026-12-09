import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { query } from '../../lib/api';
import { leadKeys } from './keys';

const PAGE_SIZE = 50;

export function useLeadMessages(leadId: string, enabled = true) {
  const result = useInfiniteQuery({
    queryKey: leadKeys.messages(leadId),
    queryFn: ({ pageParam }) => query('lead.messages', {
      lead_id: leadId,
      cursor: pageParam,
      limit: PAGE_SIZE,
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
