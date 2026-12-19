import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';
import { Skeleton } from '../../components/loading';
import { Button } from '../../components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Separator } from '../../components/ui/separator';
import { command } from '../../lib/api';
import { webhookCreateErrorMessage } from './errors';
import { fetchEventTypes, friendlyError, settingsKeys } from './keys';

export function WebhookForm({ onCreated, onCancel }: {
  onCreated: (secret: string, reset: () => void) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const eventTypes = useQuery({ queryKey: settingsKeys.eventTypes, queryFn: fetchEventTypes });
  const [url, setUrl] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [errors, setErrors] = useState<{ url?: string; types?: string }>({});

  const mutation = useMutation({
    mutationFn: () => command('webhook.create', { url: url.trim(), event_types: selected }),
    gcTime: 0,
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: settingsKeys.webhooks });
      onCreated(created.secret, () => mutation.reset());
    },
  });

  function cancel() {
    mutation.reset();
    onCancel();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const next: { url?: string; types?: string } = {};
    try {
      const parsed = new URL(url.trim());
      if (!['http:', 'https:'].includes(parsed.protocol)) next.url = 'La URL debe usar http o https.';
    } catch {
      next.url = 'Escribe una URL válida, por ejemplo https://ejemplo.com/webhooks.';
    }
    if (selected.length === 0) next.types = 'Elige al menos un evento.';
    setErrors(next);
    if (Object.keys(next).length === 0) mutation.mutate();
  }

  const mutationError = mutation.error ? webhookCreateErrorMessage(mutation.error) : null;

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Nuevo webhook</DialogTitle>
        <DialogDescription>
          Elige la URL de tu sistema y los eventos que quieres recibir.
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={submit} noValidate>
        <div className="space-y-1">
          <Label htmlFor="webhook-url">URL del webhook</Label>
          <Input
            id="webhook-url"
            type="url"
            className="font-mono text-xs md:text-xs"
            value={url}
            placeholder="https://ejemplo.com/webhooks"
            onChange={(event) => setUrl(event.target.value)}
            aria-invalid={Boolean(errors.url)}
            aria-describedby={errors.url ? 'webhook-url-error' : undefined}
          />
          {errors.url && <p id="webhook-url-error" role="alert" className="text-sm text-destructive">{errors.url}</p>}
        </div>
        <fieldset className="space-y-2" aria-describedby={errors.types ? 'webhook-types-error' : undefined}>
          <legend className="text-sm font-semibold">Eventos que recibirás</legend>
          <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
            {eventTypes.isPending && <Skeleton label="Cargando eventos…" className="h-4 w-40" />}
            {eventTypes.isError && (
              <div role="alert" className="space-y-2 text-sm">
                <p className="text-destructive">{friendlyError(eventTypes.error, 'No pudimos cargar los eventos.')}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void eventTypes.refetch()}>Reintentar</Button>
              </div>
            )}
            {eventTypes.data?.groups.map((group, groupIndex) => {
              return (
                <Fragment key={group.label}>
                  {groupIndex > 0 && <Separator />}
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold">{group.label}</h3>
                    {group.events.map((entry) => {
                      const id = `webhook-event-${entry.value.replaceAll('.', '-')}`;
                      return (
                        <Label
                          key={entry.value}
                          htmlFor={id}
                          className="flex cursor-pointer items-start gap-2 px-1 py-1 font-normal hover:bg-muted/50"
                        >
                          <input
                            id={id}
                            type="checkbox"
                            className="mt-0.5 size-4 shrink-0"
                            checked={selected.includes(entry.value)}
                            onChange={() => setSelected((current) => current.includes(entry.value)
                              ? current.filter((value) => value !== entry.value)
                              : [...current, entry.value])}
                          />
                          <span className="flex min-w-0 flex-col items-start gap-0.5">
                            <span className="text-sm leading-5">{entry.label}</span>
                            <code className="break-all border border-hairline bg-card px-1 font-mono text-xs text-muted-foreground">{entry.value}</code>
                          </span>
                        </Label>
                      );
                    })}
                  </div>
                </Fragment>
              );
            })}
          </div>
          {errors.types && <p id="webhook-types-error" role="alert" className="text-sm text-destructive">{errors.types}</p>}
        </fieldset>
        {mutationError && <p role="alert" className="text-sm text-destructive">{mutationError}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={cancel}>Cancelar</Button>
          <Button type="submit" disabled={mutation.isPending || !eventTypes.data}>
            {mutation.isPending ? 'Creando…' : 'Crear webhook'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
