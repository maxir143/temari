import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { ApiError, command, query } from '../../lib/api';
import { cn } from '../../lib/utils';
import { saveErrorMessage, secretErrorMessage } from './errors';
import { settingsKeys } from './keys';

type SecretItem = {
  secret_id: string;
  provider: string;
  label: string;
  last4: string;
  version: number;
  metadata: Record<string, string | number | boolean>;
  created_at: string;
  rotated_at: string;
  in_use: boolean;
};

type SlotItem = {
  slot: 'chat' | 'images' | 'audio' | 'transcripts';
  secret_id: string | null;
  provider: string | null;
  model_id: string | null;
  secret_label: string | null;
  last4: string | null;
};

const slotLabels: Record<SlotItem['slot'], { title: string; hint: string }> = {
  chat: { title: 'Agente de chat', hint: 'Responde a los leads.' },
  images: { title: 'Imágenes', hint: 'Sin uso todavía.' },
  audio: { title: 'Audio', hint: 'Sin uso todavía.' },
  transcripts: { title: 'Transcripciones', hint: 'Sin uso todavía.' },
};

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value));
}

function invalidKey(value: string): boolean {
  return value.trim().length < 8 || /\s/.test(value.trim());
}

/** One registry for every account secret; slots only reference a secret id and a model id. */
export function SecretsTab() {
  const queryClient = useQueryClient();
  const secrets = useQuery({
    queryKey: settingsKeys.secrets,
    queryFn: () => query('secret.list', {}),
  });
  const slots = useQuery({
    queryKey: settingsKeys.modelSlots,
    queryFn: () => query('model_slot.list', {}),
  });

  const [label, setLabel] = useState('assistant');
  const [value, setValue] = useState('');
  const [rotations, setRotations] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, { secret_id: string; model_id: string }>>({});
  const [target, setTarget] = useState<string | null>(null);

  const secretItems = (secrets.data?.items ?? []) as SecretItem[];
  const slotItems = (slots.data?.items ?? []) as SlotItem[];

  useEffect(() => {
    setDrafts(Object.fromEntries(slotItems.map((slot) => [slot.slot, {
      secret_id: slot.secret_id ?? secretItems[0]?.secret_id ?? '',
      model_id: slot.model_id ?? '',
    }])));
  }, [JSON.stringify(slotItems), JSON.stringify(secretItems)]);

  const refresh = async () => {
    setValue('');
    setRotations({});
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: settingsKeys.secrets }),
      queryClient.invalidateQueries({ queryKey: settingsKeys.modelSlots }),
    ]);
  };

  const add = useMutation({
    mutationFn: () => command('secret.set', { provider: 'openai', label: label.trim(), value: value.trim() }),
    onSuccess: refresh,
  });
  const rotate = useMutation({
    mutationFn: (secret_id: string) => command('secret.rotate', {
      secret_id, value: (rotations[secret_id] ?? '').trim(),
    }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (secret_id: string) => command('secret.remove', { secret_id }),
    onSuccess: refresh,
  });
  const saveSlot = useMutation({
    mutationFn: (slot: SlotItem['slot']) => command('model_slot.set', {
      slot,
      secret_id: drafts[slot]?.secret_id ?? '',
      model_id: drafts[slot]?.model_id.trim() ?? '',
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.modelSlots }),
  });
  const clearSlot = useMutation({
    mutationFn: (slot: SlotItem['slot']) => command('model_slot.clear', { slot }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.modelSlots }),
  });

  function addSecret(event: FormEvent) {
    event.preventDefault();
    if (!label.trim() || invalidKey(value)) return;
    add.mutate();
  }

  const loadError = secrets.error ?? slots.error;
  if (secrets.isPending || slots.isPending) {
    return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;
  }
  if (loadError instanceof ApiError && loadError.code === 'forbidden') {
    return (
      <p role="alert" className="border border-border p-6 text-sm text-muted-foreground">
        Solo el dueño o un admin puede gestionar claves y modelos.
      </p>
    );
  }

  const error = add.error ?? rotate.error ?? remove.error ?? saveSlot.error ?? clearSlot.error;
  const message = error
    ? secretErrorMessage(error, saveErrorMessage(error, 'No pudimos guardar estos ajustes.'))
    : null;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Guarda tus credenciales cifradas por proveedor y asígnelas a cada uso del asistente.
        Solo se muestra la clave final; el valor nunca vuelve a salir de tu cuenta.
      </p>
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      {(secrets.isError || slots.isError) && !error && (
        <div role="alert" className="space-y-3 border border-border p-6 text-sm">
          <p>No pudimos cargar tus claves y modelos.</p>
          <Button variant="outline" size="sm" onClick={() => {
            void secrets.refetch(); void slots.refetch();
          }}>Reintentar</Button>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">Claves</CardTitle>
          <CardDescription>Una clave por proveedor y nombre; se puede usar en varios modelos.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {secretItems.map((secret) => (
            <div key={secret.secret_id} className="space-y-2 border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium">{secret.provider} · {secret.label}</span>
                <span className="inline-flex items-center gap-2 font-mono text-xs">
                  <span aria-hidden="true" className="size-2 border border-green" />
                  ····{secret.last4} · v{secret.version}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                Actualizada {formatDate(secret.rotated_at)}
                {secret.in_use ? ' · en uso' : ' · sin uso'}
              </p>
              <div className="flex flex-wrap gap-2">
                <Input
                  type="password"
                  className="max-w-xs font-mono text-xs md:text-xs"
                  value={rotations[secret.secret_id] ?? ''}
                  placeholder="Nueva clave"
                  aria-label={`Rotar clave ${secret.label}`}
                  onChange={(event) => setRotations((prev) => ({ ...prev, [secret.secret_id]: event.target.value }))}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={rotate.isPending || invalidKey(rotations[secret.secret_id] ?? '')}
                  onClick={() => rotate.mutate(secret.secret_id)}
                >
                  Rotar
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={remove.isPending || secret.in_use}
                  title={secret.in_use ? 'Quita los modelos que la usan primero' : undefined}
                  onClick={() => setTarget(secret.secret_id)}
                >
                  Quitar
                </Button>
              </div>
              {Object.keys(secret.metadata).length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {Object.entries(secret.metadata).map(([key, val]) => `${key}: ${val}`).join(' · ')}
                </p>
              )}
            </div>
          ))}

          <form className="space-y-2 border-t pt-4" onSubmit={addSecret}>
            <p className="text-sm font-semibold">Nueva clave</p>
            <div className="flex flex-wrap gap-2">
              <Input
                className="max-w-[12rem]"
                value={label}
                placeholder="Nombre"
                aria-label="Nombre de la clave"
                onChange={(event) => setLabel(event.target.value)}
              />
              <Input
                type="password"
                className="max-w-sm font-mono text-xs md:text-xs"
                value={value}
                placeholder="sk-…"
                aria-label="Valor de la clave"
                onChange={(event) => setValue(event.target.value)}
              />
              <Button type="submit" size="sm" disabled={add.isPending || invalidKey(value)}>
                {add.isPending ? 'Guardando…' : 'Guardar'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">Modelos por uso</CardTitle>
          <CardDescription>Cada uso elige una clave y un modelo; pueden usar proveedores distintos.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {slotItems.map((slot) => {
            const meta = slotLabels[slot.slot];
            const draft = drafts[slot.slot] ?? { secret_id: '', model_id: '' };
            return (
              <div key={slot.slot} className="space-y-2 border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{meta.title}</span>
                  <span className="inline-flex items-center gap-2 text-muted-foreground">
                    <span
                      aria-hidden="true"
                      className={cn('size-2 border', slot.secret_id ? 'border-green' : 'border-border')}
                    />
                    {slot.secret_id ? `${slot.provider} · ${slot.model_id}` : meta.hint}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <select
                    className="h-9 max-w-xs border border-input bg-transparent px-3 font-mono text-xs"
                    aria-label={`Clave para ${meta.title}`}
                    value={draft.secret_id}
                    onChange={(event) => setDrafts((prev) => ({
                      ...prev, [slot.slot]: { ...draft, secret_id: event.target.value },
                    }))}
                  >
                    <option value="">Sin clave</option>
                    {secretItems.map((secret) => (
                      <option key={secret.secret_id} value={secret.secret_id}>
                        {secret.provider} · {secret.label} · ····{secret.last4}
                      </option>
                    ))}
                  </select>
                  <Input
                    className="max-w-xs font-mono text-xs md:text-xs"
                    value={draft.model_id}
                    placeholder="gpt-…"
                    aria-label={`Modelo para ${meta.title}`}
                    onChange={(event) => setDrafts((prev) => ({
                      ...prev, [slot.slot]: { ...draft, model_id: event.target.value },
                    }))}
                  />
                  <Button
                    size="sm"
                    disabled={saveSlot.isPending || !draft.secret_id || !draft.model_id.trim()}
                    onClick={() => saveSlot.mutate(slot.slot)}
                  >
                    Guardar
                  </Button>
                  {slot.secret_id && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={clearSlot.isPending}
                      onClick={() => clearSlot.mutate(slot.slot)}
                    >
                      Quitar modelo
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          {secretItems.length === 0 && (
            <Label>Guarda una clave primero para asignarla a un modelo.</Label>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        title="Quitar clave"
        description="Se borrará la credencial cifrada. Los modelos que la usan deben quitarse antes."
        confirmLabel="Quitar"
        destructive
        onConfirm={() => { if (target) remove.mutate(target); }}
      />
    </div>
  );
}
