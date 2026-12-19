import type { CsvTarget } from '@temari/contracts';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { formatDate } from '../../lib/dates';
import type { CsvFile } from './api';
import { fileRowsLabel, FILE_STATUS_LABELS, FILE_STATUS_VARIANTS } from './status';

export const CATEGORY_LABELS: Record<CsvTarget, string> = { lead: 'Leads', property: 'Propiedades' };

/** Historial: cada archivo subido con su estado de carga actual. */
export function FileList({
  files,
  onOpen,
}: {
  files: CsvFile[];
  onOpen: (fileId: string) => void;
}) {
  if (files.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Todavía no has importado ningún archivo. Empieza con una importación nueva.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto border border-hairline">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Archivos importados</caption>
        <thead>
          <tr className="border-b border-hairline">
            {[
              ['Archivo', ''],
              ['Tipo', ''],
              ['Estado', ''],
              ['Filas', 'text-right'],
              ['Fecha', 'whitespace-nowrap'],
              ['', 'text-right'],
            ].map(([heading, className]) => (
              <th
                key={heading || 'acciones'}
                scope="col"
                className={`whitespace-nowrap px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground ${className}`}
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {files.map((file) => {
            const hasTail = file.name.length > 16;
            const head = hasTail ? file.name.slice(0, -16) : '';
            const tail = hasTail ? file.name.slice(-16) : file.name;
            return (
              <tr key={file.id} className="border-b border-hairline last:border-b-0 align-top">
                <th scope="row" className="w-full max-w-0 px-2 py-2 text-left font-normal">
                  <span className="flex min-w-0" title={file.name}>
                    {head && <span className="truncate">{head}</span>}
                    <span className="shrink-0 whitespace-nowrap">{tail}</span>
                  </span>
                </th>
                <td className="whitespace-nowrap px-2 py-2">
                  <Badge variant="outline">{CATEGORY_LABELS[file.category]}</Badge>
                </td>
                <td className="whitespace-nowrap px-2 py-2">
                  <Badge variant={FILE_STATUS_VARIANTS[file.status]}>
                    {FILE_STATUS_LABELS[file.status]}
                  </Badge>
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-right text-xs text-muted-foreground tabular-nums" data-numeric>
                  {fileRowsLabel(file)}
                </td>
                <td className="whitespace-nowrap px-2 py-2 font-mono text-xs text-muted-foreground" data-numeric>
                  {formatDate(file.created_at)}
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-right">
                  <Button size="xs" variant="outline" onClick={() => onOpen(file.id)}>
                    Abrir
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
