import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import type { CsvFile, CsvFileRow } from './api';
import { countsLabel, duplicatesLabel, LOAD_STATE_LABELS, LOAD_STATE_VARIANTS, testSummaryLabel } from './status';

/**
 * Resultado de una carga y sus filas. La misma vista sirve al asistente y al
 * detalle del historial: solo cambia qué filas se le pasan.
 */
export function FileResults({
  file,
  rows,
  onRetry,
  retryPending,
  onFixMapping,
  onLoadMore,
  loadMorePending,
}: {
  file: CsvFile;
  rows: CsvFileRow[];
  onRetry: (scope: 'failed' | 'all') => void;
  retryPending: boolean;
  onFixMapping?: () => void;
  onLoadMore?: () => void;
  loadMorePending?: boolean;
}) {
  const settled = file.status !== 'loading' && file.status !== 'pending_mapping';

  return (
    <div className="space-y-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Filas cargadas</dt>
          <dd className="font-semibold">{file.loaded_count}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Fallidas al cargar</dt>
          <dd className="font-semibold">{file.failed_count}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Filas en el archivo</dt>
          <dd className="font-semibold">{file.row_count}</dd>
        </div>
      </dl>

      <p className="text-sm text-muted-foreground">
        {file.row_count === 0 && file.duplicate_count > 0
          ? duplicatesLabel(file.duplicate_count)
          : `${countsLabel(file.loaded_count, file.failed_count)} de ${file.row_count}.`}
        {testSummaryLabel(file) && ` ${testSummaryLabel(file)}`}
      </p>

      {file.row_count > 0 && file.duplicate_count > 0 && (
        <p role="status" className="border border-border bg-card p-3 text-sm">
          {duplicatesLabel(file.duplicate_count)}.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {settled && (
          <>
            <Button
              size="sm"
              disabled={retryPending || file.failed_count === 0}
              onClick={() => onRetry('failed')}
            >
              Reintentar fallidas
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={retryPending}
              onClick={() => onRetry('all')}
            >
              Reintentar todas
            </Button>
          </>
        )}
        {onFixMapping && (
          <Button size="sm" variant="outline" onClick={onFixMapping}>
            Corregir mapeo
          </Button>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hay filas que mostrar.</p>
      ) : (
        <div className="overflow-x-auto border border-border">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Filas del archivo</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">#</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Estado</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Errores</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.row_index} className="border-b border-border last:border-b-0 align-top">
                  <th scope="row" className="px-2 py-1 font-mono font-normal text-muted-foreground">
                    {row.row_index}
                  </th>
                  <td className="px-2 py-1">
                    {row.load_state ? (
                      <Badge variant={LOAD_STATE_VARIANTS[row.load_state]}>
                        {LOAD_STATE_LABELS[row.load_state]}
                      </Badge>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="px-2 py-1">
                    {row.load_errors.length > 0 && (
                      <p className="text-destructive">{row.load_errors.join(' · ')}</p>
                    )}
                    {row.load_errors.length === 0 && <span className="text-muted-foreground">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {onLoadMore && (
        <Button size="sm" variant="outline" disabled={loadMorePending} onClick={onLoadMore}>
          {loadMorePending ? 'Cargando…' : 'Ver más filas'}
        </Button>
      )}
    </div>
  );
}
