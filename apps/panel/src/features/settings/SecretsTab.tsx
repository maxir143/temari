import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { ApiError, command, query } from '../../lib/api';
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

function focusSlot(slot: SlotItem['slot']) {
  const row = document.getElementById(`modelo-${slot}`);
  row?.focus();
  row?.scrollIntoView({ block: 'center' });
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
  const [rotating, setRotating] = useState<{ id: string; value: string } | null>(null);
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
    setRotating(null);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: settingsKeys.secrets }),
      queryClient.invalidateQueries({ queryKey: settingsKeys.modelSlots }),
    ]);
  };

  const add = useMutation({
    mutationFn: () => command('secret.set', { provider: 'openai', label: label.trim(), value: value.trim() }),
    onSuccess: () => { setLabel(''); return refresh(); },
  });
  const rotate = useMutation({
    mutationFn: (secret_id: string) => command('secret.rotate', {
      secret_id, value: (rotating?.id === secret_id ? rotating.value : '').trim(),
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
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: settingsKeys.secrets }),
      queryClient.invalidateQueries({ queryKey: settingsKeys.modelSlots }),
    ]),
  });
  const clearSlot = useMutation({
    mutationFn: (slot: SlotItem['slot']) => command('model_slot.clear', { slot }),
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: settingsKeys.secrets }),
      queryClient.invalidateQueries({ queryKey: settingsKeys.modelSlots }),
    ]),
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

  const targetSecret = secretItems.find((secret) => secret.secret_id === target);

  return (
    <div className="space-y-6">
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

      <section aria-labelledby="claves-title" className="space-y-3">
        <div>
          <h2 id="claves-title" className="text-sm font-semibold">Claves</h2>
          <p className="text-sm text-muted-foreground">
            Una clave por proveedor y nombre; se puede usar en varios modelos.
          </p>
        </div>

        <form
          className="grid grid-cols-[12rem_minmax(0,1fr)_6rem] items-center gap-2 border-b border-border pb-4"
          onSubmit={addSecret}
        >
          <Input
            value={label}
            placeholder="Nombre"
            aria-label="Nombre de la clave"
            onChange={(event) => setLabel(event.target.value)}
          />
          <Input
            type="password"
            className="font-mono text-xs"
            value={value}
            placeholder="sk-…"
            aria-label="Valor de la clave"
            onChange={(event) => setValue(event.target.value)}
          />
          <Button type="submit" className="w-24" disabled={add.isPending || invalidKey(value)}>
            {add.isPending ? 'Guardando…' : 'Guardar'}
          </Button>
        </form>

        {secretItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aún no hay claves.</p>
        ) : (
          <ul>
            {secretItems.map((secret) => {
              const editing = rotating?.id === secret.secret_id;
              const users = slotItems.filter((slot) => slot.secret_id === secret.secret_id);
              const blocked = users.length > 0 || secret.in_use;
              const noteId = `clave-${secret.secret_id}-en-uso`;
              const details = [
                secret.provider,
                `v${secret.version}`,
                `Creada ${formatDate(secret.created_at)}`,
                ...(secret.rotated_at !== secret.created_at
                  ? [`Rotada ${formatDate(secret.rotated_at)}`]
                  : []),
                ...Object.entries(secret.metadata).map(([key, val]) => `${key}: ${val}`),
              ];

              return (
                <li key={secret.secret_id} className="border-b border-border py-2">
                  <div className="grid grid-cols-[12rem_minmax(0,1fr)_6rem_6rem] items-center gap-2">
                    <span className="truncate text-sm font-semibold" title={secret.label}>
                      {secret.label}
                    </span>
                    {editing ? (
                      <Input
                        autoFocus
                        type="password"
                        className="font-mono text-xs"
                        value={rotating.value}
                        placeholder="Pega la nueva clave"
                        aria-label={`Nueva clave para ${secret.label}`}
                        onChange={(event) => setRotating({ id: secret.secret_id, value: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            setRotating(null);
                          } else if (event.key === 'Enter') {
                            event.preventDefault();
                            if (!invalidKey(rotating.value)) rotate.mutate(secret.secret_id);
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="h-8 w-full cursor-text border border-border bg-card px-2.5 text-left font-mono text-xs hover:border-input"
                        aria-label={`Rotar clave ${secret.label}`}
                        onClick={() => setRotating({ id: secret.secret_id, value: '' })}
                      >
                        <span aria-hidden="true" className="select-none blur-[3px]">sk-••••••••••••••••</span>
                        {secret.last4}
                      </button>
                    )}
                    {editing ? (
                      <Button
                        className="w-24"
                        disabled={rotate.isPending || invalidKey(rotating.value)}
                        onClick={() => rotate.mutate(secret.secret_id)}
                      >
                        Rotar
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        className="w-24"
                        onClick={() => setRotating({ id: secret.secret_id, value: '' })}
                      >
                        Rotar
                      </Button>
                    )}
                    {editing ? (
                      <Button variant="ghost" className="w-24" onClick={() => setRotating(null)}>
                        Cancelar
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        className="w-24"
                        disabled={remove.isPending || blocked}
                        aria-describedby={blocked ? noteId : undefined}
                        onClick={() => setTarget(secret.secret_id)}
                      >
                        Quitar
                      </Button>
                    )}
                  </div>
                  <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    {details.map((detail, index) => <span key={index}>{detail}</span>)}
                    {blocked && (
                      <span id={noteId}>
                        En uso por {users.map((user, index) => (
                          <span key={user.slot}>
                            {index > 0 && ', '}
                            <a
                              href={`#modelo-${user.slot}`}
                              className="underline decoration-brass underline-offset-2"
                              onClick={(event) => {
                                event.preventDefault();
                                focusSlot(user.slot);
                              }}
                            >
                              {slotLabels[user.slot].title}
                            </a>
                          </span>
                        ))}. Quítala de esos modelos para poder borrarla.
                      </span>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="modelos-title" className="space-y-3">
        <div>
          <h2 id="modelos-title" className="text-sm font-semibold">Modelos por uso</h2>
          <p className="text-sm text-muted-foreground">
            Cada uso elige una clave y un modelo; pueden usar proveedores distintos.
          </p>
        </div>
        {secretItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Guarda una clave primero para asignarla a un modelo.
          </p>
        ) : (
          <ul>
            {slotItems.map((slot) => {
              const meta = slotLabels[slot.slot];
              const draft = drafts[slot.slot] ?? { secret_id: '', model_id: '' };
              const dirty = draft.secret_id !== (slot.secret_id ?? '')
                || draft.model_id.trim() !== (slot.model_id ?? '');
              const saved = Boolean(slot.secret_id);

              return (
                <li key={slot.slot} id={`modelo-${slot.slot}`} tabIndex={-1} className="border-b border-border py-2">
                  <div className="grid grid-cols-[12rem_14rem_minmax(0,1fr)_6rem] items-center gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">{meta.title}</p>
                      <p className="text-xs text-muted-foreground">{meta.hint}</p>
                    </div>
                    <select
                      className="h-8 w-full border border-input bg-transparent px-2 font-mono text-xs"
                      aria-label={`Clave para ${meta.title}`}
                      value={draft.secret_id}
                      onChange={(event) => setDrafts((prev) => ({
                        ...prev, [slot.slot]: { ...draft, secret_id: event.target.value },
                      }))}
                    >
                      <option value="">Sin clave</option>
                      {secretItems.map((secret) => (
                        <option key={secret.secret_id} value={secret.secret_id}>
                          {secret.label}
                        </option>
                      ))}
                    </select>
                    <Input
                      className="font-mono text-xs"
                      value={draft.model_id}
                      placeholder="gpt-…"
                      aria-label={`Modelo para ${meta.title}`}
                      onChange={(event) => setDrafts((prev) => ({
                        ...prev, [slot.slot]: { ...draft, model_id: event.target.value },
                      }))}
                    />
                    {dirty ? (
                      <Button
                        className="w-24"
                        disabled={saveSlot.isPending || !draft.secret_id || !draft.model_id.trim()}
                        onClick={() => saveSlot.mutate(slot.slot)}
                      >
                        Guardar
                      </Button>
                    ) : saved ? (
                      <Button
                        variant="outline"
                        className="w-24"
                        disabled={clearSlot.isPending}
                        onClick={() => clearSlot.mutate(slot.slot)}
                      >
                        Quitar
                      </Button>
                    ) : (
                      <Button variant="outline" className="w-24" disabled>Guardar</Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        title="Quitar clave"
        description={`Se borrará la clave cifrada «${targetSecret?.label ?? ''}». No se puede deshacer.`}
        confirmText={targetSecret?.label ?? ''}
        confirmLabel="Quitar"
        destructive
        onConfirm={() => { if (target) remove.mutate(target); }}
      />
    </div>
  );
}
