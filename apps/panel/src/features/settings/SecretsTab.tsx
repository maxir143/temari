import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Skeleton } from '../../components/loading';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { ApiError, command, query } from '../../lib/api';
import { saveErrorMessage, secretErrorMessage } from './errors';
import { settingsKeys } from './keys';
import { invalidKey, SecretKeyRow, type SecretItem, type SlotItem } from './SecretKeyRow';

const slotLabels: Record<SlotItem['slot'], { title: string; hint: string; live?: true }> = {
  chat: { title: 'Agente de chat', hint: 'Responde a los leads.', live: true },
  images: { title: 'Imágenes', hint: 'Describe las fotos de los leads para que el agente las lea en el chat.' },
  audio: { title: 'Audio', hint: 'Sin uso todavía.' },
  transcripts: { title: 'Transcripciones', hint: 'Transcribe las notas de voz de los leads; el agente lee las palabras en el chat.' },
};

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

  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [provider, setProvider] = useState<'openai' | 'anthropic' | 'openai_compatible'>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const [rotating, setRotating] = useState<{ id: string; value: string } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { secret_id: string; model_id: string }>>({});
  const [target, setTarget] = useState<string | null>(null);
  const [clearSlotTarget, setClearSlotTarget] = useState<SlotItem['slot'] | null>(null);
  const [showMore, setShowMore] = useState<boolean | null>(null);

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
    mutationFn: () => command('secret.set', {
      provider,
      label: label.trim(),
      value: value.trim(),
      ...(baseUrl.trim() ? { metadata: { base_url: baseUrl.trim() } } : {}),
    }),
    onSuccess: () => { setLabel(''); setBaseUrl(''); return refresh(); },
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

  const validLabel = (v: string) => /^[\p{L}\p{N}._-]{1,40}$/u.test(v.trim());
  const showLabelError = label.trim() !== '' && !validLabel(label);
  const canSave = !add.isPending && validLabel(label) && !invalidKey(value)
    && (provider !== 'openai_compatible' || baseUrl.trim() !== '');
  const loadError = secrets.error ?? slots.error;
  if (secrets.isPending || slots.isPending) {
    return <Skeleton label="Cargando claves y modelos…" className="h-48" />;
  }
  if (loadError instanceof ApiError && loadError.code === 'forbidden') {
    return (
      <p role="alert" className="border border-hairline p-6 text-sm text-muted-foreground">
        Solo el dueño o un admin puede gestionar claves y modelos.
      </p>
    );
  }

  const error = add.error ?? rotate.error ?? remove.error ?? saveSlot.error ?? clearSlot.error;
  const message = error
    ? secretErrorMessage(error, saveErrorMessage(error, 'No pudimos guardar estos ajustes.'))
    : null;

  const targetSecret = secretItems.find((secret) => secret.secret_id === target);
  const mainSlots = slotItems.filter((slot) => slotLabels[slot.slot].live);
  const hiddenSlots = slotItems.filter((slot) => !slotLabels[slot.slot].live);
  const hiddenConfigured = hiddenSlots.some((slot) => slot.secret_id);

  function renderSlotRow(slot: SlotItem, withHint: boolean) {
    const meta = slotLabels[slot.slot];
    const draft = drafts[slot.slot] ?? { secret_id: '', model_id: '' };
    const saved = Boolean(slot.secret_id);
    const dirty = saved
      ? draft.secret_id !== slot.secret_id || draft.model_id.trim() !== (slot.model_id ?? '')
      : draft.model_id.trim() !== '';

    return (
      <li key={slot.slot} id={`modelo-${slot.slot}`} tabIndex={-1} className="grid grid-cols-1 items-center gap-x-2 gap-y-1 border-b border-hairline py-3 lg:grid-cols-[12rem_14rem_minmax(0,1fr)_12.5rem]">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{meta.title}</p>
          {withHint && <p className="text-xs text-muted-foreground">{meta.hint}</p>}
        </div>
        <Select
          value={draft.secret_id || '__none__'}
          onValueChange={(value) => setDrafts((prev) => ({
            ...prev,
            [slot.slot]: { ...draft, secret_id: value === '__none__' ? '' : value },
          }))}
        >
          <SelectTrigger className="w-full font-mono text-xs" aria-label={`Clave para ${meta.title}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__none__">Sin clave</SelectItem>
            {secretItems.map((secret) => (
              <SelectItem key={secret.secret_id} value={secret.secret_id}>
                {secret.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          className="font-mono text-xs"
          value={draft.model_id}
          placeholder="modelo"
          aria-label={`Modelo para ${meta.title}`}
          onChange={(event) => setDrafts((prev) => ({
            ...prev, [slot.slot]: { ...draft, model_id: event.target.value },
          }))}
        />
        <div className="grid grid-cols-2 gap-2">
          {dirty ? (
            <Button
              className="col-span-2"
              variant={saveSlot.isPending || !draft.secret_id || !draft.model_id.trim() ? 'outline' : 'default'}
              disabled={saveSlot.isPending || !draft.secret_id || !draft.model_id.trim()}
              onClick={() => saveSlot.mutate(slot.slot)}
            >
              Guardar
            </Button>
          ) : saved ? (
            <Button
              variant="outline"
              className="col-span-2"
              disabled={clearSlot.isPending}
              onClick={() => setClearSlotTarget(slot.slot)}
            >
              Quitar
            </Button>
          ) : null}
        </div>
      </li>
    );
  }

  return (
    <div className="space-y-10">
      <div className="space-y-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          Las claves se guardan cifradas y solo se muestra el final: el valor no vuelve a salir de tu cuenta.
        </p>
        {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
        {(secrets.isError || slots.isError) && !error && (
          <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
            <p>No pudimos cargar tus claves y modelos.</p>
            <Button variant="outline" size="sm" onClick={() => {
              void secrets.refetch(); void slots.refetch();
            }}>Reintentar</Button>
          </div>
        )}
      </div>

      <section aria-labelledby="claves-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="claves-title" className="text-base font-semibold">Claves</h2>
          <p className="text-sm text-muted-foreground">
            Una clave por proveedor y nombre; se puede usar en varios modelos. Un endpoint
            compatible con OpenAI necesita además su URL base.
          </p>
        </div>

        <form
          className="grid grid-cols-1 items-end gap-x-2 gap-y-3 border-b border-hairline pb-4 lg:grid-cols-[12rem_minmax(0,1fr)_12.5rem]"
          onSubmit={addSecret}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="clave-nombre">Nombre</Label>
            <Input
              id="clave-nombre"
              value={label}
              maxLength={40}
              placeholder="Ej. OpenAI producción"
              aria-label="Nombre de la clave"
              aria-describedby={showLabelError ? 'clave-nombre-ayuda' : undefined}
              onChange={(event) => setLabel(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="clave-valor">Clave</Label>
            <Input
              id="clave-valor"
              type="password"
              className="font-mono text-xs"
              value={value}
              placeholder="sk-…"
              aria-label="Valor de la clave"
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="submit"
              className="col-span-2"
              variant={canSave || add.isPending ? 'default' : 'outline'}
              disabled={!canSave}
            >
              {add.isPending ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="clave-proveedor">Proveedor</Label>
            <Select value={provider} onValueChange={(value) => setProvider(value as typeof provider)}>
              <SelectTrigger id="clave-proveedor" className="w-full text-xs" aria-label="Proveedor de la clave">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="openai">OpenAI</SelectItem>
                <SelectItem value="anthropic">Anthropic</SelectItem>
                <SelectItem value="openai_compatible">Compatible con OpenAI</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="clave-url-base">URL base (solo compatibles con OpenAI)</Label>
            <Input
              id="clave-url-base"
              className="font-mono text-xs"
              value={baseUrl}
              placeholder="https://api.openai.com/v1"
              aria-label="URL base del endpoint"
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </div>
          <span className="hidden lg:block" />
          {showLabelError && (
            <p id="clave-nombre-ayuda" className="col-span-1 text-xs text-destructive lg:col-span-3">
              El nombre admite letras, números, punto, guion y guion bajo, sin espacios.
            </p>
          )}
        </form>

        {secretItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aún no hay claves.</p>
        ) : (
          <ul>
            {secretItems.map((secret) => {
              const editing = rotating?.id === secret.secret_id;
              const users = slotItems
                .filter((slot) => slot.secret_id === secret.secret_id)
                .map((slot) => ({ slot: slot.slot, title: slotLabels[slot.slot].title }));

              return (
                <SecretKeyRow
                  key={secret.secret_id}
                  secret={secret}
                  editing={editing}
                  rotatingValue={editing ? rotating.value : ''}
                  users={users}
                  blocked={users.length > 0 || secret.in_use}
                  noteId={`clave-${secret.secret_id}-en-uso`}
                  rotatingPending={rotate.isPending}
                  removingPending={remove.isPending}
                  onStartRotate={() => setRotating({ id: secret.secret_id, value: '' })}
                  onValueChange={(value) => setRotating({ id: secret.secret_id, value })}
                  onRotateKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setRotating(null);
                    } else if (event.key === 'Enter') {
                      event.preventDefault();
                      if (!invalidKey(rotating?.value ?? '')) rotate.mutate(secret.secret_id);
                    }
                  }}
                  onRotate={() => rotate.mutate(secret.secret_id)}
                  onCancelRotate={() => setRotating(null)}
                  onRemove={() => setTarget(secret.secret_id)}
                  onFocusSlot={focusSlot}
                />
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="modelos-title" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="modelos-title" className="text-base font-semibold">Modelos por uso</h2>
        {secretItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Guarda una clave primero para asignarla a un modelo.
          </p>
        ) : (
          <>
            <ul>
              {mainSlots.map((slot) => renderSlotRow(slot, true))}
            </ul>
            {hiddenSlots.length > 0 && (
              <details
                className="group"
                open={showMore ?? hiddenConfigured}
                onToggle={(event) => setShowMore(event.currentTarget.open)}
              >
                <summary className="flex cursor-pointer list-none items-center gap-1 py-3 text-sm text-muted-foreground transition-colors duration-[120ms] ease-out hover:text-foreground [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden="true" />
                  Sin uso todavía: {hiddenSlots.map((slot) => slotLabels[slot.slot].title).join(', ')}
                </summary>
                <ul>
                  {hiddenSlots.map((slot) => renderSlotRow(slot, false))}
                </ul>
              </details>
            )}
          </>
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

      <ConfirmDialog
        open={clearSlotTarget !== null}
        onOpenChange={(open) => { if (!open) setClearSlotTarget(null); }}
        title="Quitar modelo"
        description={clearSlotTarget === 'chat'
          ? 'El asistente dejará de responder a tus leads hasta que asignes otro modelo.'
          : 'Este uso quedará sin modelo hasta que asignes otro.'}
        confirmLabel="Quitar"
        destructive
        onConfirm={() => { if (clearSlotTarget) clearSlot.mutate(clearSlotTarget); }}
      />
    </div>
  );
}
