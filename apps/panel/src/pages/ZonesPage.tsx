import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { z } from 'zod';
import { zoneList } from '@temari/contracts';
import { ConfirmDialog } from '../components/confirm-dialog';
import { Skeleton } from '../components/loading';
import { PageHeader } from '../components/page-header';
import { Button } from '../components/ui/button';
import { Card, CardDescription } from '../components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { ZoneForm } from '../features/inventory/ZoneForm';
import { inventoryKeys } from '../features/inventory/keys';
import { zoneDeleteErrorMessage } from '../features/inventory/zoneErrors';
import { friendlyError } from '../features/settings/keys';
import { command, query } from '../lib/api';
import { cn } from '../lib/utils';

const PAGE_SIZE = 50;

type Zone = z.output<typeof zoneList.output>['items'][number];

function memberText(member: Zone['members'][number]): string {
  const parts: string[] = [];
  if (member.state) parts.push(`Estado: ${member.state}`);
  if (member.city) parts.push(`Ciudad: ${member.city}`);
  if (member.neighborhood) parts.push(`Colonia: ${member.neighborhood}`);
  return parts.join(' · ');
}

const columns = ['Nombre', 'Alias', 'Lugares', 'Propiedades activas', 'Acciones'] as const;

export function ZonesPage() {
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Zone | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Zone | null>(null);

  const zones = useInfiniteQuery({
    queryKey: inventoryKeys.zones,
    queryFn: ({ pageParam }) => query('zone.list', { cursor: pageParam, limit: PAGE_SIZE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  });

  const remove = useMutation({
    mutationFn: (id: string) => command('zone.delete', { zone_id: id }),
    onSuccess: () => {
      setDeleteTarget(null);
      return queryClient.invalidateQueries({ queryKey: inventoryKeys.zones });
    },
  });

  const items = zones.data?.pages.flatMap((page) => page.items) ?? [];

  const openCreate = () => {
    remove.reset();
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (zone: Zone) => {
    remove.reset();
    setEditing(zone);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditing(null);
  };

  const loadError = zones.error
    ? friendlyError(zones.error, 'No pudimos cargar las zonas.')
    : null;

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col bg-background">
      <PageHeader
        title="Zonas"
        actions={(
          <Button onClick={openCreate}>
            <Plus aria-hidden />
            Nueva zona
          </Button>
        )}
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {zones.isPending && (
          <Skeleton label="Cargando zonas…" className="h-48 p-4" />
        )}

        {!zones.isPending && loadError && (
          <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
            <p>{loadError}</p>
            <Button variant="outline" size="sm" onClick={() => void zones.refetch()}>
              Reintentar
            </Button>
          </div>
        )}

        {!zones.isPending && remove.error && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {zoneDeleteErrorMessage(remove.error, 'No pudimos eliminar la zona. Inténtalo de nuevo.')}
          </p>
        )}

        {!zones.isPending && !loadError && items.length === 0 && (
          <Card className="gap-2 py-10 text-center">
            <CardDescription>
              Una zona le da al asistente otro nombre para uno o más lugares, por ejemplo «Zona Metro».
            </CardDescription>
          </Card>
        )}

        {!zones.isPending && !loadError && items.length > 0 && (
          <>
            <div className="overflow-x-auto border border-hairline" tabIndex={0} aria-label="Zonas">
              <table className="w-full text-left text-sm" aria-label="Zonas">
                <caption className="sr-only">Zonas del asistente</caption>
                <thead>
                  <tr className="border-b border-hairline">
                    {columns.map((column) => (
                      <th
                        key={column}
                        scope="col"
                        className={cn(
                          'px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground',
                          column === 'Acciones' && 'text-right',
                          column === 'Propiedades activas' && 'text-right',
                        )}
                      >
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((zone) => (
                    <tr key={zone.id} className="border-b border-hairline align-top last:border-b-0">
                      <td className="px-2 py-1 font-medium">{zone.name}</td>
                      <td className="px-2 py-1 text-muted-foreground">
                        {zone.aliases.length > 0 ? zone.aliases.join(', ') : '—'}
                      </td>
                      <td className="px-2 py-1">
                        {zone.members.slice(0, 5).map((member, index) => (
                          <span key={index} className="block text-xs text-muted-foreground">
                            {memberText(member)}
                          </span>
                        ))}
                        {zone.members.length > 5 && (
                          <details className="mt-1">
                            <summary className="cursor-pointer select-none whitespace-nowrap text-xs text-muted-foreground">
                              Ver {zone.members.length - 5} más
                            </summary>
                            {zone.members.slice(5).map((member, index) => (
                              <span key={index} className="block text-xs text-muted-foreground">
                                {memberText(member)}
                              </span>
                            ))}
                          </details>
                        )}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums" data-numeric>
                        {zone.active_properties}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">
                        <div className="flex justify-end gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Editar zona "${zone.name}"`}
                            onClick={() => openEdit(zone)}
                          >
                            Editar
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Eliminar zona "${zone.name}"`}
                            disabled={remove.isPending}
                            onClick={() => {
                              remove.reset();
                              setDeleteTarget(zone);
                            }}
                          >
                            Eliminar
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {zones.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={zones.isFetchingNextPage}
                  onClick={() => void zones.fetchNextPage()}
                >
                  {zones.isFetchingNextPage ? 'Cargando…' : 'Cargar más'}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <Dialog open={formOpen} onOpenChange={(open) => { if (!open) closeForm(); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? 'Editar zona' : 'Nueva zona'}</DialogTitle>
            <DialogDescription>
              Un nombre o alias para uno o varios lugares que el asistente resuelve al buscar.
            </DialogDescription>
          </DialogHeader>
          <ZoneForm
            key={editing?.id ?? 'new'}
            zone={editing ?? undefined}
            onSaved={closeForm}
            onCancel={closeForm}
          />
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title="Eliminar zona"
        description={
          deleteTarget
            ? `El asistente dejará de usar la zona "${deleteTarget.name}". Las propiedades no se modifican.`
            : ''
        }
        confirmLabel="Eliminar"
        destructive
        onConfirm={() => deleteTarget && remove.mutate(deleteTarget.id)}
      />
    </div>
  );
}
