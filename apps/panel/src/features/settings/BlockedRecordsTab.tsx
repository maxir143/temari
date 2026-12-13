import { useQuery } from '@tanstack/react-query';
import { Button } from '../../components/ui/button';
import { Card, CardDescription } from '../../components/ui/card';
import { fetchBlockedRecords, friendlyError, settingsKeys } from './keys';

const phaseLabels: Record<string, string> = {
  transform: 'Transformación',
  load: 'Carga',
};

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value));
}

export function BlockedRecordsTab() {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: settingsKeys.blockedRecords,
    queryFn: fetchBlockedRecords,
    refetchInterval: 30_000,
  });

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
      {isError && !error && (
        <p role="alert" className="text-sm text-destructive">
          No pudimos cargar los registros bloqueados.
        </p>
      )}

      {data && data.items.length === 0 && !loadError && (
        <Card className="gap-2 py-10 text-center">
          <CardDescription>No hay registros bloqueados.</CardDescription>
        </Card>
      )}

      {data && data.items.length > 0 && (
        <div className="overflow-x-auto border border-border">
          <table className="w-full text-left text-xs" aria-label="Registros bloqueados">
            <caption className="sr-only">Registros de entrada bloqueados</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Origen</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Clave de dedup</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Motivo</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Fase</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Intentos</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Actualizado</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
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
    </div>
  );
}
