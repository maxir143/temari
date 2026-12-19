import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import type { CsvFile, CsvFileRow } from './api';
import { errorDetail, errorLabel, isMappingError } from './errorLabel';
import { duplicatesLabel, FILE_STATUS_HELP, LOAD_STATE_LABELS, LOAD_STATE_VARIANTS, testSummaryLabel } from './status';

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
  // `row_count` cuenta las filas no duplicadas (cargadas + fallidas al asentar); el total las suma.
  const totalRows = file.row_count + file.duplicate_count;
  const hasDuplicates = file.duplicate_count > 0;
  const noFailed = file.failed_count === 0;
  const statusHelp = FILE_STATUS_HELP[file.status];
  const unmapped = file.status === 'pending_mapping';
  // Un fallo de mapeo durante la carga contradice el resumen de la prueba.
  const summary = settled && !noFailed ? null : testSummaryLabel(file);
  const failedRows = rows.filter((row) => row.load_state === 'failed' || row.load_errors.length > 0);
  const mappingOnly =
    Boolean(onFixMapping) &&
    failedRows.length > 0 &&
    failedRows.every((row) => row.load_errors.length > 0 && row.load_errors.every(isMappingError));
  return (
    <div className="space-y-4">
      {statusHelp && <p className="text-sm text-muted-foreground">{statusHelp}</p>}
      <dl className={`grid gap-3 text-sm ${hasDuplicates ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
        <div>
          <dt className="text-xs text-muted-foreground">Filas cargadas</dt>
          <dd className="font-semibold">{file.loaded_count}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Fallidas al cargar</dt>
          <dd className="font-semibold">{file.failed_count}</dd>
        </div>
        {hasDuplicates && (
          <div>
            <dt className="text-xs text-muted-foreground">Omitidas (ya importadas)</dt>
            <dd className="font-semibold">{file.duplicate_count}</dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-muted-foreground">Filas en el archivo</dt>
          <dd className="font-semibold">{totalRows}</dd>
        </div>
      </dl>

      {summary && <p className="text-sm text-muted-foreground">{summary}</p>}

      {file.row_count > 0 && hasDuplicates && (
        <p role="status" className="border border-hairline bg-card p-3 text-sm">
          {duplicatesLabel(file.duplicate_count)}.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {settled && !mappingOnly && (
          <>
            <Button
              size="sm"
              disabled={retryPending || noFailed}
              title={noFailed ? 'No hay filas fallidas' : undefined}
              aria-describedby={noFailed ? 'retry-failed-reason' : undefined}
              onClick={() => onRetry('failed')}
            >
              Reintentar fallidas
            </Button>
            {noFailed && (
              <span id="retry-failed-reason" className="sr-only">No hay filas fallidas</span>
            )}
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
        {mappingOnly && (
          <p className="text-sm text-muted-foreground">
            Reintentar no lo arregla: primero corrige el mapeo de columnas.
          </p>
        )}
        {onFixMapping && (
          <Button size="sm" variant={mappingOnly || file.status === 'pending_mapping' ? undefined : 'outline'} onClick={onFixMapping}>
            Corregir mapeo
          </Button>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hay filas que mostrar.</p>
      ) : (
        <div className="overflow-x-auto border border-hairline">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Filas del archivo</caption>
            <thead>
              <tr className="border-b border-hairline">
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">#</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Estado</th>
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Errores</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const labels = row.load_errors.map(errorLabel);
                // El detalle de mapeo solo repite el resumen, no nombra columnas.
                const hasDetail =
                  !row.load_errors.every(isMappingError) &&
                  labels.some((label, index) => label !== row.load_errors[index]);
                return (
                  <tr key={row.row_index} className="border-b border-hairline last:border-b-0 align-top">
                    <th scope="row" className="px-2 py-1 font-mono font-normal text-muted-foreground">
                      {row.row_index}
                    </th>
                    <td className="px-2 py-1">
                      {unmapped ? (
                        <Badge variant="outline">Sin mapear</Badge>
                      ) : row.load_state ? (
                        <Badge variant={LOAD_STATE_VARIANTS[row.load_state]}>
                          {LOAD_STATE_LABELS[row.load_state]}
                        </Badge>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-2 py-1">
                      {labels.length > 0 && <p className="text-destructive">{labels.join(' · ')}</p>}
                      {labels.length === 0 && <span className="text-muted-foreground">—</span>}
                      {hasDetail && (
                        <details className="mt-1">
                          <summary className="cursor-pointer select-none whitespace-nowrap text-muted-foreground">Ver detalle</summary>
                          <ul className="ml-4 list-disc space-y-0.5 font-mono text-[11px]">
                            {row.load_errors.flatMap(errorDetail).map((line, index) => (
                              <li key={index} className="break-all">{line}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </td>
                  </tr>
                );
              })}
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
