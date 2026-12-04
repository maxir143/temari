import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { ApiError, command, query } from '../../lib/api';
import { cn } from '../../lib/utils';
import { saveErrorMessage } from './errors';
import { settingsKeys } from './keys';

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value));
}

/** The key is written once; reads only ever return last4, version and rotation time. */
export function AssistantTab() {
  const queryClient = useQueryClient();
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: settingsKeys.assistantKey,
    queryFn: () => query('assistant_key.get', {}),
  });
  const [apiKey, setApiKey] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const save = useMutation({
    mutationFn: (value: string) => data?.configured
      ? command('assistant_key.rotate', { api_key: value })
      : command('assistant_key.set', { api_key: value }),
    onSuccess: async () => {
      setApiKey('');
      setInputError(null);
      await queryClient.invalidateQueries({ queryKey: settingsKeys.assistantKey });
    },
  });

  const remove = useMutation({
    mutationFn: () => command('assistant_key.remove', {}),
    onSuccess: async () => {
      setApiKey('');
      await queryClient.invalidateQueries({ queryKey: settingsKeys.assistantKey });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = apiKey.trim();
    if (value.length < 8 || /\s/.test(value)) {
      setInputError('Escribe una clave válida, sin espacios.');
      return;
    }
    setInputError(null);
    save.mutate(value);
  }

  if (isPending) return <div aria-busy="true" className="h-48 animate-pulse rounded-lg bg-muted" />;

  if (error instanceof ApiError && error.code === 'forbidden') {
    return (
      <p role="alert" className="rounded-lg border p-6 text-sm text-muted-foreground">
        Solo el dueño o un admin puede configurar la clave del asistente.
      </p>
    );
  }

  const loadError = isError
    ? saveErrorMessage(error, 'No pudimos cargar la configuración del asistente.')
    : null;
  const saveError = save.error
    ? saveErrorMessage(save.error, 'No pudimos guardar la clave. Inténtalo de nuevo.')
    : null;
  const removeError = remove.error
    ? saveErrorMessage(remove.error, 'No pudimos quitar la clave. Inténtalo de nuevo.')
    : null;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        El asistente usa tu propia clave de OpenAI. Se guarda cifrada y solo tú puedes cambiarla o quitarla;
        sin clave, el asistente no responde.
      </p>

      {loadError && (
        <div role="alert" className="space-y-3 rounded-lg border p-6 text-sm">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()}>Reintentar</Button>
        </div>
      )}
      {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
      {removeError && <p role="alert" className="text-sm text-destructive">{removeError}</p>}

      {data && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Clave del asistente</CardTitle>
            <CardDescription className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={cn('size-2 rounded-full', data.configured ? 'bg-primary' : 'bg-muted-foreground')}
              />
              {data.configured ? 'Clave configurada' : 'Sin clave'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {data.configured && (
              <dl className="space-y-1 text-sm">
                <div className="flex gap-2">
                  <dt className="text-muted-foreground">Clave:</dt>
                  <dd className="font-mono">····{data.last4}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-muted-foreground">Versión:</dt>
                  <dd>v{data.version}</dd>
                </div>
                {data.rotated_at && (
                  <div className="flex gap-2">
                    <dt className="text-muted-foreground">Actualizada:</dt>
                    <dd>{formatDate(data.rotated_at)}</dd>
                  </div>
                )}
              </dl>
            )}

            <form className="space-y-2" onSubmit={submit}>
              <Label htmlFor="assistant-key">
                {data.configured ? 'Nueva clave (rotar)' : 'Clave de OpenAI'}
              </Label>
              <Input
                id="assistant-key"
                type="password"
                value={apiKey}
                maxLength={512}
                autoComplete="off"
                placeholder="sk-…"
                onChange={(event) => setApiKey(event.target.value)}
                aria-invalid={Boolean(inputError)}
                aria-describedby={inputError ? 'assistant-key-error' : undefined}
              />
              {inputError && (
                <p id="assistant-key-error" role="alert" className="text-sm text-destructive">{inputError}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={save.isPending}>
                  {save.isPending
                    ? 'Guardando…'
                    : data.configured ? 'Rotar clave' : 'Guardar clave'}
                </Button>
                {data.configured && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={remove.isPending}
                    onClick={() => setConfirmRemove(true)}
                  >
                    {remove.isPending ? 'Quitando…' : 'Quitar clave'}
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Quitar clave"
        description="Se borrará la clave cifrada y el asistente dejará de responder."
        confirmLabel="Quitar"
        destructive
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
