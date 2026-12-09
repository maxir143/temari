import type { CsvTarget, csvPreview } from '@temari/contracts';
import type { z } from 'zod';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { previewErrorMessage } from './errors';
import { fieldLabel, type FieldDraft } from './mapping';

type PreviewOutput = z.output<(typeof csvPreview)['output']>;

/** Raíz jsonb donde el motor guarda las columnas sin mapear, por tipo. */
const PRESERVED: Record<CsvTarget, { key: string; label: string }> = {
  lead: { key: 'attributes', label: 'Atributos sin mapear' },
  property: { key: 'metadata', label: 'Metadatos sin mapear' },
};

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
  data: PreviewOutput | undefined;
  fields: FieldDraft[];
  target: CsvTarget;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  if (isPending) {
    return <div aria-busy="true" aria-label="Revisando el archivo" className="h-24 animate-pulse bg-muted" />;
  }
  if (isError) {
    return (
      <div role="alert" className="space-y-2 border border-border p-3 text-sm">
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
  const rowsWithErrors = data.sample.filter((row) => row.errors.length > 0).length;
  const preserved = PRESERVED[target];
  const hasPreserved = data.sample.some(
    (row) => typeof row.values[preserved.key] === 'object' && row.values[preserved.key] !== null,
  );

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {data.row_count} {data.row_count === 1 ? 'fila' : 'filas'} en el archivo · muestra de{' '}
        {data.sample.length} · {mapped.length} {mapped.length === 1 ? 'campo mapeado' : 'campos mapeados'}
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

      {data.unmapped.length > 0 && (
        <div className="border border-border p-3 text-sm">
          <p className="text-muted-foreground">
            {data.unmapped.length}{' '}
            {data.unmapped.length === 1 ? 'columna sin mapear se guardará' : 'columnas sin mapear se guardarán'}{' '}
            en {preserved.label.toLowerCase()} de cada registro, sin perder el valor original.
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            {data.unmapped.map((column) => (
              <Badge key={column} variant="outline" className="font-mono text-xs normal-case">
                {column || '(sin nombre)'}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {mapped.length === 0 || data.sample.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hay filas para mostrar.</p>
      ) : (
        <div className="overflow-x-auto border border-border">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Vista previa de los valores mapeados</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">#</th>
                {mapped.map((field) => (
                  <th key={field.target} scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">
                    {fieldLabel(target, field.target)}
                  </th>
                ))}
                {hasPreserved && (
                  <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">
                    {preserved.label}
                  </th>
                )}
                <th scope="col" className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground">Errores</th>
              </tr>
            </thead>
            <tbody>
              {data.sample.map((row) => (
                <tr key={row.row} className="border-b border-border last:border-b-0 align-top">
                  <th scope="row" className="px-2 py-1 font-mono text-muted-foreground">{row.row}</th>
                  {mapped.map((field) => {
                    const value = readPath(row.values, field.target);
                    const fromDefault = field.defaultValue !== '' && formatValue(value) === field.defaultValue;
                    return (
                      <td key={field.target} className="px-2 py-1 font-mono break-all">
                        {value === null || value === undefined ? (
                          <span className="text-muted-foreground">null</span>
                        ) : (
                          formatValue(value)
                        )}
                        {fromDefault && (
                          <Badge variant="secondary" className="ml-1 normal-case">por defecto</Badge>
                        )}
                      </td>
                    );
                  })}
                  {hasPreserved && (
                    <td className="px-2 py-1 font-mono break-all">
                      {typeof row.values[preserved.key] === 'object' && row.values[preserved.key] !== null ? (
                        <details>
                          <summary className="cursor-pointer text-muted-foreground">
                            {`<json> ${Object.keys(row.values[preserved.key] as object).length}`}
                          </summary>
                          <pre className="mt-1 whitespace-pre-wrap">
                            {JSON.stringify(row.values[preserved.key], null, 1)}
                          </pre>
                        </details>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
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
