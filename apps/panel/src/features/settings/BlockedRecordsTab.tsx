import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Skeleton } from '../../components/loading';
import { Button } from '../../components/ui/button';
import { Card, CardDescription } from '../../components/ui/card';
import { command, query } from '../../lib/api';
import { formatDateTime } from '../../lib/dates';
import { cn } from '../../lib/utils';
import { errorDetail, errorLabel, isMappingError } from '../import/errorLabel';
import { fetchBlockedRecords, friendlyError, settingsKeys } from './keys';

const columns = ['Origen', 'Motivo', 'Etapa', 'Intentos', 'Actualizado', 'Acción'] as const;

const PAGE_SIZE = 100;

const phaseLabels: Record<string, string> = {
  extract: 'Lectura del archivo',
  transform: 'Procesamiento de datos',
  load: 'Guardado',
};

const sourceLabels: Record<string, string> = {
  csv: 'Importación CSV',
  api: 'API',
  manual: 'Manual',
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  email: 'Correo',
};

export function BlockedRecordsTab() {
  const queryClient = useQueryClient();
  const [replayed, setReplayed] = useState<string[]>([]);
  const [replayNotice, setReplayNotice] = useState(false);
  const account = useQuery({
    queryKey: settingsKeys.account,
    queryFn: () => query('account.me', {}),
  });
  const canReplay = account.data?.scopes.includes('connections:write') ?? false;

  const replay = useMutation({
    mutationFn: (id: string) => command('inbound.replay', { inbound_record_id: id }),
    onSuccess: (_result, id) => {
      setReplayed((ids) => [...ids, id]);
      setReplayNotice(true);
      return queryClient.invalidateQueries({ queryKey: settingsKeys.blockedRecords });
    },
  });

  const { data, isPending, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useInfiniteQuery({
      queryKey: settingsKeys.blockedRecords,
      queryFn: ({ pageParam }) => fetchBlockedRecords(pageParam),
      initialPageParam: undefined as { updated_at: string; id: string } | undefined,
      getNextPageParam: (lastPage) => {
        if (lastPage.items.length < PAGE_SIZE) return undefined;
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

  if (isPending) return <Skeleton label="Cargando los registros bloqueados…" className="h-48" />;

  const loadError = error
    ? friendlyError(error, 'No pudimos cargar los registros bloqueados.')
    : null;

  return (
    <section aria-labelledby="bloqueados-title" className="border-t border-foreground pt-4 space-y-4">
      <div>
        <h2 id="bloqueados-title" className="text-base font-semibold">Registros bloqueados</h2>
      </div>

      {loadError && (
        <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>Reintentar</Button>
        </div>
      )}
      {replayNotice && (
        <p role="status" className="text-sm text-muted-foreground">
          Reintento enviado. El registro sale de la lista cuando termina de procesarse.
        </p>
      )}
      {data && items.length === 0 && !loadError && (
        <Card className="gap-2 py-10 text-center">
          <CardDescription>No hay registros bloqueados.</CardDescription>
        </Card>
      )}

      {items.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">
            Reintentar vuelve a procesar el registro desde la etapa que falló. Sale de esta lista cuando termina.
          </p>
          <div className="overflow-x-auto border border-hairline" tabIndex={0} aria-label="Registros bloqueados">
            <table className="w-full text-left text-sm" aria-label="Registros bloqueados">
              <caption className="sr-only">Registros de entrada bloqueados</caption>
              <thead>
                <tr className="border-b border-hairline">
                  {columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className={cn(
                        'px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground',
                        column === 'Motivo' && 'min-w-[10rem]',
                        column === 'Origen' && 'whitespace-nowrap',
                        (column === 'Intentos' || column === 'Acción') && 'text-right',
                      )}
                    >{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const pending = replay.isPending && replay.variables === item.id;
                  const rowError = replay.error && replay.variables === item.id
                    ? friendlyError(replay.error, 'No pudimos reintentar este registro. Inténtalo de nuevo.')
                    : null;
                  return (
                    <tr key={item.id} className="border-b border-hairline last:border-b-0 align-top">
                      <td className="whitespace-nowrap px-2 py-1">
                        {sourceLabels[item.source] ?? item.source}
                      </td>
                      <td className="w-full min-w-[10rem] px-2 py-1">
                        {errorLabel(item.reason)}
                        {isMappingError(item.reason) && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {item.source === 'csv' ? (
                              <>
                                Corrige el mapeo en{' '}
                                <Link to="/importaciones" className="text-primary underline underline-offset-4">Importaciones</Link>{' '}
                                y luego reintenta.
                              </>
                            ) : (
                              'Corrige el mapeo de la conexión y luego reintenta.'
                            )}
                          </p>
                        )}
                        {item.reason !== null && !isMappingError(item.reason) && errorLabel(item.reason) !== item.reason && (
                          <details className="mt-1">
                            <summary className="cursor-pointer select-none whitespace-nowrap text-muted-foreground">Ver detalle</summary>
                            <ul className="ml-4 list-disc space-y-0.5 font-mono text-[11px]">
                              {errorDetail(item.reason).map((line, index) => (
                                <li key={index} className="break-all">{line}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                        <details className="mt-1">
                          <summary className="cursor-pointer select-none whitespace-nowrap text-muted-foreground">Ver identificador</summary>
                          <code className="block break-all font-mono text-[11px]">{item.dedup_key}</code>
                        </details>
                      </td>
                      <td className="px-2 py-1">
                        {item.blocked_phase ? (phaseLabels[item.blocked_phase] ?? item.blocked_phase) : '—'}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums" data-numeric>{item.attempts}</td>
                      <td className="whitespace-nowrap px-2 py-1">{formatDateTime(item.updated_at)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">
                        {canReplay && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending || replayed.includes(item.id)}
                            onClick={() => {
                              replay.reset();
                              setReplayNotice(false);
                              replay.mutate(item.id);
                            }}
                          >
                            {pending ? 'Reintentando…' : 'Reintentar'}
                          </Button>
                        )}
                        {replayed.includes(item.id) && !rowError && (
                          <p className="mt-1 text-xs text-muted-foreground">Reintento en curso</p>
                        )}
                        {rowError && <p role="alert" className="mt-1 text-xs text-destructive">{rowError}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {hasNextPage && (
        <Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          {isFetchingNextPage ? 'Cargando…' : 'Cargar más'}
        </Button>
      )}
    </section>
  );
}
