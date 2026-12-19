import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { mcpServerList } from '@temari/contracts';
import { useState } from 'react';
import type { z } from 'zod';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Skeleton } from '../../components/loading';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Dialog } from '../../components/ui/dialog';
import { command } from '../../lib/api';
import { mcpServerErrorMessage } from './errors';
import { fetchMcpServers, isForbidden, settingsKeys } from './keys';
import { McpServerForm } from './McpServerForm';

type McpServer = z.output<typeof mcpServerList.output>['servers'][number];

export function McpServersSection() {
  const queryClient = useQueryClient();
  const { data, isPending, error, refetch } = useQuery({
    queryKey: settingsKeys.mcpServers,
    queryFn: fetchMcpServers,
  });
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [target, setTarget] = useState<McpServer | null>(null);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: settingsKeys.mcpServers });

  const toggle = useMutation({
    mutationFn: (server: McpServer) => command('mcp_server.update', {
      mcp_server_id: server.mcp_server_id,
      status: server.status === 'active' ? 'inactive' : 'active',
    }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => command('mcp_server.delete', { mcp_server_id: id }),
    onSuccess: () => invalidate(),
  });

  if (isPending) return <Skeleton label="Cargando servidores MCP…" className="h-32" />;

  if (isForbidden(error)) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {mcpServerErrorMessage(error, 'Solo el dueño o un admin puede gestionar servidores MCP.')}
      </p>
    );
  }

  const loadError = error
    ? mcpServerErrorMessage(error, 'No pudimos cargar tus servidores MCP.')
    : null;
  const servers = data?.servers ?? [];

  const openCreate = () => {
    toggle.reset();
    remove.reset();
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (server: McpServer) => {
    toggle.reset();
    remove.reset();
    setEditing(server);
    setFormOpen(true);
  };

  return (
    <div className="space-y-3">
      {loadError && (
        <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>Reintentar</Button>
        </div>
      )}
      {toggle.error && (
        <p role="alert" className="text-sm text-destructive">
          {mcpServerErrorMessage(toggle.error, 'No pudimos actualizar el servidor MCP. Inténtalo de nuevo.')}
        </p>
      )}
      {remove.error && (
        <p role="alert" className="text-sm text-destructive">
          {mcpServerErrorMessage(remove.error, 'No pudimos eliminar el servidor MCP. Inténtalo de nuevo.')}
        </p>
      )}

      {data && servers.length === 0 && !loadError && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Aún no tienes servidores MCP. Crea uno para que el asistente use las herramientas de tu sistema.
          </p>
          <Button size="sm" onClick={openCreate}>Nuevo servidor MCP</Button>
        </div>
      )}

      {servers.length > 0 && (
        <>
          <div className="flex justify-end">
            <Button size="sm" onClick={openCreate}>Nuevo servidor MCP</Button>
          </div>
          <ul className="space-y-3" aria-label="Servidores MCP del host">
            {servers.map((server) => {
              const active = server.status === 'active';
              return (
                <li key={server.mcp_server_id}>
                  <Card className="gap-3">
                    <CardHeader>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <CardTitle className="break-words text-sm font-semibold">
                            {server.name}
                          </CardTitle>
                          <CardDescription className="break-all font-mono text-xs">
                            {server.url}
                          </CardDescription>
                        </div>
                        <Badge
                          variant={active ? 'default' : 'secondary'}
                          className={active ? 'text-green' : undefined}
                        >
                          {active ? 'Activo' : 'Inactivo'}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="flex flex-wrap items-end justify-between gap-3">
                      <div className="min-w-0 space-y-2">
                        <p className="text-xs text-muted-foreground">
                          {server.key_last4 ? `Clave …${server.key_last4}` : 'Sin clave'}
                        </p>
                        <div
                          className="flex max-w-full flex-wrap gap-1"
                          aria-label={`Herramientas de ${server.name}`}
                        >
                          {server.tools === null ? (
                            <span className="text-xs text-muted-foreground">
                              Todas las herramientas
                            </span>
                          ) : (
                            server.tools.map((tool) => (
                              <Badge
                                key={tool}
                                variant="outline"
                                className="max-w-full truncate font-mono text-xs"
                                title={tool}
                              >
                                {tool}
                              </Badge>
                            ))
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Editar servidor "${server.name}"`}
                          onClick={() => openEdit(server)}
                        >
                          Editar
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`${active ? 'Desactivar' : 'Activar'} servidor "${server.name}"`}
                          disabled={toggle.isPending}
                          onClick={() => toggle.mutate(server)}
                        >
                          {active ? 'Desactivar' : 'Activar'}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Eliminar servidor "${server.name}"`}
                          disabled={remove.isPending}
                          onClick={() => {
                            remove.reset();
                            setTarget(server);
                          }}
                        >
                          Eliminar
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditing(null);
        }}
      >
        {formOpen && (
          <McpServerForm
            server={editing}
            onCancel={() => {
              setFormOpen(false);
              setEditing(null);
            }}
            onDone={() => {
              setFormOpen(false);
              setEditing(null);
            }}
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        title="Eliminar servidor MCP"
        description={`El asistente dejará de usar las herramientas de ${target?.name ?? 'este servidor'}. Esta acción no se puede deshacer.`}
        confirmLabel="Eliminar"
        destructive
        onConfirm={() => { if (target) remove.mutate(target.mcp_server_id); }}
      />
    </div>
  );
}
