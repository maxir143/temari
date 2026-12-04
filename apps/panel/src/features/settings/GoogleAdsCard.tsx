import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { API_URL } from '../../config';
import { command, query } from '../../lib/api';
import { CopyButton } from './CopyButton';
import { ConnectionCard } from './ConnectionCard';
import { saveErrorMessage } from './errors';
import { settingsKeys } from './keys';
import type { ConnectionItem } from './labels';

type Revealed = { webhookUrl: string; secret?: string };

export function GoogleAdsCard({
  items,
  busy,
  onDisconnect,
}: {
  items: ConnectionItem[];
  busy: boolean;
  onDisconnect: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('Formulario de Google Ads');
  const [nameError, setNameError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);

  const mutation = useMutation({
    mutationFn: () => command('connection.create', { source: 'google_ads', name: name.trim() }),
    gcTime: 0,
    onSuccess: async (created) => {
      let webhookPath: string | undefined;
      try {
        const refreshed = await query('connection.list', {});
        webhookPath = refreshed.items.find((item) => item.id === created.connection_id)?.webhook_path;
      } catch {
        // The key was returned once: reveal it even if the follow-up read fails.
      }
      await queryClient.invalidateQueries({ queryKey: settingsKeys.connections });
      setRevealed({
        webhookUrl: webhookPath ? `${API_URL}${webhookPath}` : '',
        secret: created.secret,
      });
    },
  });

  function create(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 80) {
      setNameError('Escribe un nombre de hasta 80 caracteres.');
      return;
    }
    setNameError(null);
    mutation.mutate();
  }

  const error = mutation.error ? saveErrorMessage(mutation.error, 'No pudimos crear la conexión. Inténtalo de nuevo.') : null;

  return (
    <ConnectionCard
      title="Google Ads"
      description="Recibe los leads de tus formularios en Temari con una clave por formulario."
      items={items}
      busy={busy}
      onDisconnect={onDisconnect}
    >
      <form className="space-y-2" onSubmit={create}>
        <Label htmlFor="google-ads-name">Nombre de la conexión</Label>
        <Input
          id="google-ads-name"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? 'google-ads-name-error' : undefined}
        />
        {nameError && (
          <p id="google-ads-name-error" role="alert" className="text-sm text-destructive">{nameError}</p>
        )}
        <Button type="submit" size="sm" disabled={mutation.isPending}>
          {mutation.isPending ? 'Creando…' : 'Crear conexión'}
        </Button>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {revealed && (
        <div role="status" className="space-y-3 rounded-lg border bg-muted/30 p-3">
          <p className="font-medium">Guarda esta clave: no la volverás a ver.</p>
          <SecretLine
            id="google-ads-webhook"
            label="URL del webhook"
            value={revealed.webhookUrl}
            missing="No pudimos obtener la URL del webhook. Vuelve a crear la conexión."
          />
          <SecretLine
            id="google-ads-secret"
            label="Clave"
            value={revealed.secret}
            missing="La respuesta no incluyó la clave. Crea otra conexión para obtenerla."
          />
          <ol className="list-inside list-decimal space-y-1 text-muted-foreground">
            <li>Abre el formulario de leads en Google Ads y ve a la configuración del webhook.</li>
            <li>Pega la URL del webhook en el campo correspondiente.</li>
            <li>Pega la clave y guarda el formulario.</li>
          </ol>
          <Button variant="outline" size="sm" onClick={() => { setRevealed(null); mutation.reset(); }}>Listo</Button>
        </div>
      )}
    </ConnectionCard>
  );
}

function SecretLine({ id, label, value, missing }: {
  id: string;
  label: string;
  value?: string;
  missing: string;
}) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {value ? (
        <div className="flex flex-wrap items-center gap-2">
          <code id={id} className="min-w-0 flex-1 break-all text-xs">{value}</code>
          <CopyButton value={value} label={label.toLowerCase()} />
        </div>
      ) : (
        <p id={id} role="alert" className="text-sm text-destructive">{missing}</p>
      )}
    </div>
  );
}
