import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { command } from '../../lib/api';
import { importErrorMessage, mappingsErrorMessage } from './errors';
import { fetchCsvMappings, importKeys } from './keys';
import type { CsvTarget } from '@temari/contracts';

const targetLabels: Record<CsvTarget, string> = { lead: 'Leads', property: 'Propiedades' };

export function SavedMappings() {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const list = useQuery({ queryKey: importKeys.mappings, queryFn: () => fetchCsvMappings() });

  const remove = useMutation({
    mutationFn: (id: string) => command('csv_mapping.delete', { mapping_id: id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: importKeys.mappings });
      setTarget(null);
    },
  });

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle>Mapeos guardados</CardTitle>
        <CardDescription>Reutiliza un mapeo en la primera pantalla del asistente.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {list.isPending && (
          <div aria-busy="true" aria-label="Cargando mapeos" className="h-16 animate-pulse bg-muted" />
        )}

        {list.isError && (
          <div role="alert" className="space-y-2 border border-border p-3 text-sm">
            <p>{mappingsErrorMessage(list.error)}</p>
            <Button variant="outline" size="sm" onClick={() => void list.refetch()}>Reintentar</Button>
          </div>
        )}

        {remove.error && (
          <p role="alert" className="text-sm text-destructive">
            {importErrorMessage(remove.error, 'No pudimos eliminar el mapeo. Inténtalo de nuevo.')}
          </p>
        )}

        {list.data && list.data.items.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Aún no tienes mapeos guardados. Al terminar de mapear una importación podrás guardarlo.
          </p>
        )}

        {list.data && list.data.items.length > 0 && (
          <ul aria-label="Mapeos guardados" className="space-y-2">
            {list.data.items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 border border-border p-3">
                <div className="min-w-0 space-y-1">
                  <p className="truncate text-sm font-semibold">{item.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {item.mapping.fields.length}{' '}
                    {item.mapping.fields.length === 1 ? 'campo' : 'campos'} ·{' '}
                    {new Date(item.updated_at).toLocaleDateString('es')}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{targetLabels[item.target]}</Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={remove.isPending}
                    aria-label={`Eliminar mapeo ${item.name}`}
                    onClick={() => setTarget({ id: item.id, name: item.name })}
                  >
                    Eliminar
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        title="Eliminar mapeo"
        description={`Se borrará el mapeo ${target?.name ?? ''}. Las importaciones ya hechas no cambian.`}
        confirmLabel="Eliminar"
        destructive
        onConfirm={() => { if (target) remove.mutate(target.id); }}
      />
    </Card>
  );
}
