import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Skeleton } from '../../components/loading';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Dialog } from '../../components/ui/dialog';
import { command } from '../../lib/api';
import { formatDate } from '../../lib/dates';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { CopyButton } from './CopyButton';
import { WEBHOOK_FORBIDDEN, webhookErrorMessage } from './errors';
import { fetchWebhooks, isForbidden, settingsKeys } from './keys';
import { WebhookForm } from './WebhookForm';

export function WebhooksTab() {
  const queryClient = useQueryClient();
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: settingsKeys.webhooks,
    queryFn: fetchWebhooks,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [target, setTarget] = useState<{ id: string; url: string } | null>(null);
  const resetCreate = useRef<() => void>(() => {});

  const remove = useMutation({
    mutationFn: (id: string) => command('webhook.delete', { webhook_id: id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.webhooks }),
  });

  if (isPending) return <Skeleton label="Cargando webhooks…" className="h-48" />;

  if (isForbidden(error)) {
    return (
      <section aria-labelledby="webhooks-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="webhooks-title" className="text-base font-semibold">Webhooks</h2>
          <p className="text-sm text-muted-foreground">
            Recibe copias firmadas de los eventos de tu cuenta en tu propio sistema.
          </p>
        </div>
        <p role="alert" className="text-sm text-destructive">{WEBHOOK_FORBIDDEN}</p>
      </section>
    );
  }

  const forbidden = isForbidden(remove.error);
  const loadError = error
    ? webhookErrorMessage(error, 'No pudimos cargar tus webhooks.')
    : null;

  return (
    <section aria-labelledby="webhooks-title" className="border-t border-foreground pt-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="webhooks-title" className="text-base font-semibold">Webhooks</h2>
          <p className="text-sm text-muted-foreground">
            Recibe copias firmadas de los eventos de tu cuenta en tu propio sistema.
          </p>
        </div>
        <Button size="sm" onClick={() => setDialogOpen(true)}>Nuevo webhook</Button>
      </div>

      {forbidden && <p role="alert" className="text-sm text-destructive">{WEBHOOK_FORBIDDEN}</p>}
      {!forbidden && loadError && (
        <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>Reintentar</Button>
        </div>
      )}
      {remove.error && !forbidden && (
        <p role="alert" className="text-sm text-destructive">
          {webhookErrorMessage(remove.error, 'No pudimos eliminar el webhook. Inténtalo de nuevo.')}
        </p>
      )}
      {isError && !error && (
        <p role="alert" className="text-sm text-destructive">No pudimos cargar tus webhooks.</p>
      )}

      {secret && (
        <Card className="gap-3 border border-hairline bg-card">
          <CardHeader>
            <CardTitle className="text-sm font-semibold">Tu webhook está listo</CardTitle>
            <CardDescription>Guarda este secreto: no lo volverás a ver.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Secreto</p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all border border-hairline bg-card px-1 font-mono text-xs">{secret}</code>
                <CopyButton value={secret} label="secreto" />
              </div>
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer text-primary decoration-brass underline-offset-4 hover:underline">
                Cómo verificar la firma
              </summary>
              <p className="mt-2 text-muted-foreground">
                Temari usa Standard Webhooks. Envía las cabeceras <code className="border border-hairline bg-card px-1 font-mono text-xs">webhook-id</code>,
                {' '}<code className="border border-hairline bg-card px-1 font-mono text-xs">webhook-timestamp</code> y <code className="border border-hairline bg-card px-1 font-mono text-xs">webhook-signature: v1,&lt;firma&gt;</code>.
                La firma es un HMAC-SHA256 aplicado a <code className="border border-hairline bg-card px-1 font-mono text-xs">id.timestamp.cuerpo</code>. Verifícala antes de procesar el evento.
              </p>
            </details>
            <Button variant="outline" size="sm" onClick={() => { resetCreate.current(); setSecret(null); }}>Listo</Button>
          </CardContent>
        </Card>
      )}

      {data && data.items.length === 0 && !loadError && (
        <p className="text-sm text-muted-foreground">
          Aún no tienes webhooks. Crea uno para recibir eventos firmados de leads, citas,
          mensajes, bajas, propiedades, proyectos y del sistema.
        </p>
      )}
      {data && data.items.length > 0 && (
        <ul className="space-y-3" aria-label="Webhooks">
          {data.items.map((item) => (
            <li key={item.id}>
              <Card className="gap-3">
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <CardTitle className="break-all font-mono text-xs">{item.url}</CardTitle>
                      <CardDescription>
                        Creado el {formatDate(item.created_at)}
                      </CardDescription>
                    </div>
                    <Badge variant={item.status === 'active' ? 'default' : 'secondary'} className={item.status === 'active' ? 'text-green' : undefined}>
                      {item.status === 'active' ? 'Activo' : 'Desactivado'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-wrap items-end justify-between gap-3">
                  <div className="flex max-w-full flex-wrap gap-1" aria-label="Eventos del webhook">
                    {item.event_types.map((type) => (
                      <Badge key={type} variant="outline" className="max-w-full whitespace-normal break-all font-mono text-xs" title={type}>
                        {type}
                      </Badge>
                    ))}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => setTarget({ id: item.id, url: item.url })}
                  >
                    Eliminar
                  </Button>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={dialogOpen} onOpenChange={(open) => {
        if (!open) resetCreate.current();
        setDialogOpen(open);
      }}>
        {dialogOpen && (
          <WebhookForm
            onCancel={() => { resetCreate.current(); setDialogOpen(false); }}
            onCreated={(createdSecret, reset) => {
              resetCreate.current = reset;
              setDialogOpen(false);
              setSecret(createdSecret);
            }}
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        title="Eliminar webhook"
        description={`Se dejará de enviar eventos a ${target?.url ?? 'esta URL'}.`}
        confirmLabel="Eliminar"
        destructive
        onConfirm={() => { if (target) remove.mutate(target.id); }}
      />
    </section>
  );
}
