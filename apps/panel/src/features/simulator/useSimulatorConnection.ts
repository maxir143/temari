import { useMutation, useQuery } from '@tanstack/react-query';
import { command, query } from '../../lib/api';
import { queryClient } from '../../lib/query';

export const SIMULATED_SOURCE = 'simulated';
export const SIMULATED_NAME = 'Canal simulado';

/**
 * `simulated` is a connection source, so the panel bootstraps it exactly like
 * any other channel: one connection per account, discovered through the query.
 */
export function useSimulatorConnection() {
  const connections = useQuery({
    queryKey: ['connection.list'],
    queryFn: () => query('connection.list', {}),
  });

  const simulated = connections.data?.items.find(
    (item) => item.kind === SIMULATED_SOURCE && item.status === 'active',
  );

  const create = useMutation({
    mutationFn: () => command('connection.create', {
      source: SIMULATED_SOURCE,
      name: SIMULATED_NAME,
    }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['connection.list'] });
    },
  });

  return {
    connection: simulated,
    isPending: connections.isPending,
    isError: connections.isError,
    error: connections.error,
    refetch: () => void connections.refetch(),
    create,
  };
}
