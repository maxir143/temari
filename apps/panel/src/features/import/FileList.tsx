import type { CsvTarget } from '@temari/contracts';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import type { CsvFile } from './api';
import { countsLabel, FILE_STATUS_LABELS, FILE_STATUS_VARIANTS, shortDate } from './status';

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
    <div className="overflow-x-auto border border-border">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Archivos importados</caption>
        <thead>
          <tr className="border-b border-border">
            {['Archivo', 'Tipo', 'Estado', 'Filas', 'Fecha', ''].map((heading) => (
              <th
                key={heading}
                scope="col"
                className="px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground"
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {files.map((file) => (
            <tr key={file.id} className="border-b border-border last:border-b-0 align-top">
              <th scope="row" className="px-2 py-2 text-left font-normal">
                <Button variant="link" className="h-auto p-0 text-left text-sm" onClick={() => onOpen(file.id)}>
                  {file.name}
                </Button>
              </th>
              <td className="px-2 py-2">
                <Badge variant="outline">{CATEGORY_LABELS[file.category]}</Badge>
              </td>
              <td className="px-2 py-2">
                <Badge variant={FILE_STATUS_VARIANTS[file.status]}>
                  {FILE_STATUS_LABELS[file.status]}
                </Badge>
              </td>
              <td className="px-2 py-2 text-xs text-muted-foreground">
                {countsLabel(file.loaded_count, file.failed_count)} de {file.row_count}
              </td>
              <td className="px-2 py-2 font-mono text-xs text-muted-foreground">
                {shortDate(file.created_at)}
              </td>
              <td className="px-2 py-2 text-right">
                <Button size="xs" variant="outline" onClick={() => onOpen(file.id)}>
                  Abrir
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
