import { useInfiniteQuery } from '@tanstack/react-query';
import { query } from '../../lib/api';
import { leadKeys } from './keys';
import type { ListFilters } from './types';

const PAGE_SIZE = 50;

/**
 * One infinite query per filter: polling refetches every loaded page in order,
 * and each page after the first uses the fresh cursor returned by the previous one.
 */
export function useLeadList(filters: ListFilters) {
  const result = useInfiniteQuery({
    queryKey: leadKeys.list(filters),
    queryFn: ({ pageParam }) => query('lead.list', {
      ...filters,
      cursor: pageParam,
      limit: PAGE_SIZE,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 10_000,
  });

  const seen = new Set<string>();
  const items = (result.data?.pages ?? []).flatMap((page) => page.items).filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });

  return {
    items,
    isPending: result.isPending,
    isError: result.isError,
    error: result.error,
    isFetching: result.isFetching,
    hasMore: result.hasNextPage,
    isFetchingMore: result.isFetchingNextPage,
    loadMore: () => void result.fetchNextPage(),
    refetch: () => void result.refetch(),
  };
}
