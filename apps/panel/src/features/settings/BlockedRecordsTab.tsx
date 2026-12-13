import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/ui/button';
import { Card, CardDescription } from '../../components/ui/card';
import { fetchBlockedRecords, friendlyError, settingsKeys } from './keys';

const columns = ['Origen', 'Clave de dedup', 'Motivo', 'Fase', 'Intentos', 'Actualizado'] as const;

const phaseLabels: Record<string, string> = {
  transform: 'Transformación',
  load: 'Carga',
};

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value));
}

export function BlockedRecordsTab() {
  const queryClient = useQueryClient();
  const { data, isPending, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useInfiniteQuery({
      queryKey: settingsKeys.blockedRecords,
      queryFn: ({ pageParam }) => fetchBlockedRecords(pageParam),
      initialPageParam: undefined as { updated_at: string; id: string } | undefined,
      getNextPageParam: (lastPage) => {
        const last = lastPage.items.at(-1);
        return last ? { updated_at: last.updated_at, id: last.id } : undefined;
      },
      refetchInterval: 30_000,
    });

  const items = data?.pages.flatMap((page) => page.items) ?? [];

  // Refetching a merged list returns only the newest page; reset instead of keeping a stale tail.
  if (!hasNextPage && data && data.pages.length > 1 && data.pages[0]?.items.length === 0) {
    void queryClient.resetQueries({ queryKey: settingsKeys.blockedRecords });
  }

  if (isPending) return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;

  const loadError = error
    ? friendlyError(error, 'No pudimos cargar los registros bloqueados.')
    : null;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Registros de entrada que no pudieron transformarse ni cargarse. Mientras sigan
        bloqueados, esos contactos no se atienden.
      </p>

      {loadError && (
        <div role="alert" className="space-y-3 border border-border p-6 text-sm">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>Reintentar</Button>
        </div>
      )}
      {data && items.length === 0 && !loadError && (
        <Card className="gap-2 py-10 text-center">
          <CardDescription>No hay registros bloqueados.</CardDescription>
        </Card>
      )}

      {items.length > 0 && (
        <div className="overflow-x-auto border border-border" tabIndex={0}>
          <table className="w-full text-left text-xs" aria-label="Registros bloqueados">
            <caption className="sr-only">Registros de entrada bloqueados</caption>
            <thead>
              <tr className="border-b border-border">
                {columns.map((column) => (
                  <th key={column} scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-border last:border-b-0 align-top">
                  <td className="px-2 py-1">{item.source}</td>
                  <td className="px-2 py-1 font-mono">{item.dedup_key}</td>
                  <td className="px-2 py-1">{item.reason ?? '—'}</td>
                  <td className="px-2 py-1">
                    {item.blocked_phase ? (phaseLabels[item.blocked_phase] ?? item.blocked_phase) : '—'}
                  </td>
                  <td className="px-2 py-1">{item.attempts}</td>
                  <td className="px-2 py-1">{formatDateTime(item.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasNextPage && (
        <Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          {isFetchingNextPage ? 'Cargando…' : 'Cargar más'}
        </Button>
      )}
    </div>
  );
}
