import type { CsvTarget } from '@temari/contracts';
import { Skeleton } from '../../components/loading';
import { Button } from '../../components/ui/button';
import type { CsvPreviewResult } from './api';
import { previewErrorMessage } from './errors';
import { fieldLabel, type FieldDraft } from './mapping';

function readPath(values: Record<string, unknown>, path: string): unknown {
  let node: unknown = values;
  for (const part of path.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function formatValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function MappedPreview({
  data,
  fields,
  target,
  isPending,
  isError,
  error,
  onRetry,
}: {
  data: CsvPreviewResult | undefined;
  fields: FieldDraft[];
  target: CsvTarget;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (isPending) {
    return <Skeleton label="Revisando el archivo…" className="h-24" />;
  }
  if (isError) {
    return (
      <div role="alert" className="space-y-2 border border-hairline p-3 text-sm">
        <p>{previewErrorMessage(error)}</p>
        <Button variant="outline" size="sm" onClick={onRetry}>Reintentar</Button>
      </div>
    );
  }
  if (!data) {
    return (
      <p className="text-sm text-muted-foreground">
        Asigna al menos una columna para ver la vista previa con los primeros registros.
      </p>
    );
  }

  // La vista previa solo trae los primeros registros: los errores de filas posteriores
  // se resuelven al importar, donde la fila con error se omite.
  const mapped = fields.filter((field) => field.columns.length > 0);
  const rowsWithErrors = data.rows.filter((row) => row.errors.length > 0).length;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {data.total} {data.total === 1 ? 'fila' : 'filas'} en el archivo · muestra de{' '}
        {data.rows.length} · {mapped.length} {mapped.length === 1 ? 'campo mapeado' : 'campos mapeados'}
        {rowsWithErrors > 0 && ` · ${rowsWithErrors} con errores`}
      </p>

      {data.column_errors.length > 0 && (
        <div role="alert" className="space-y-1 border border-destructive p-3 text-sm text-destructive">
          <p className="font-semibold">El mapeo apunta a columnas que no están en el archivo:</p>
          <ul className="list-disc pl-5">
            {data.column_errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}

      {mapped.length === 0 || data.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hay filas para mostrar.</p>
      ) : (
        <div className="overflow-x-auto border border-hairline">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Vista previa de los valores mapeados</caption>
            <thead>
              <tr className="border-b border-hairline">
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">#</th>
                {mapped.map((field) => (
                  <th key={field.target} scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">
                    {fieldLabel(target, field.target)}
                  </th>
                ))}
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Errores</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.row_index} className="border-b border-hairline last:border-b-0 align-top">
                  <th scope="row" className="px-2 py-1 font-mono text-muted-foreground">{row.row_index}</th>
                  {mapped.map((field) => {
                    const value = readPath(row.values, field.target);
                    return (
                      <td key={field.target} className="px-2 py-1 font-mono break-all">
                        {value === null || value === undefined ? (
                          <span className="text-muted-foreground">null</span>
                        ) : (
                          formatValue(value)
                        )}
                      </td>
                    );
                  })}
                  <td className="px-2 py-1 text-destructive">
                    {row.errors.length === 0 ? '' : row.errors.join(' · ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
