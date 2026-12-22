import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { assistantConfigList } from '@temari/contracts';
import { AfterHandoff, DEFAULT_ASSISTANT_KNOBS, PLAYBOOK_TEMPLATES, type AssistantKnobs as Knobs } from '@temari/contracts';
import { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import type { z } from 'zod';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Skeleton } from '../../components/loading';
import { Badge } from '../../components/ui/badge';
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
import { Switch } from '../../components/ui/switch';
import { Textarea } from '../../components/ui/textarea';
import { ApiError, command, query } from '../../lib/api';
import { formatDate } from '../../lib/dates';
import { cn } from '../../lib/utils';
import { friendlyError, isForbidden, settingsKeys } from './keys';
import {
  afterHandoffLabels,
  followUpPresetLabels,
  goalLabels,
  handoffLabels,
  handoffMessageModeLabels,
  handoffTriggers,
  offerScopeLabels,
  offersLabels,
  openerLabels,
  pacePresetLabels,
  requiredFieldLabels,
  requiredFields,
  schedulingPresetLabels,
  toneLabels,
} from './labels';

type VersionItem = z.output<typeof assistantConfigList.output>['items'][number];

const goalOptions = Object.keys(goalLabels) as (keyof typeof goalLabels)[];
const toneOptions = Object.keys(toneLabels) as (keyof typeof toneLabels)[];
const paceOptions = Object.keys(pacePresetLabels) as (keyof typeof pacePresetLabels)[];
const followUpOptions = Object.keys(followUpPresetLabels) as (keyof typeof followUpPresetLabels)[];
const schedulingOptions = Object.keys(schedulingPresetLabels) as (keyof typeof schedulingPresetLabels)[];
const offersOptions = Object.keys(offersLabels) as (keyof typeof offersLabels)[];
const openerOptions = Object.keys(openerLabels) as (keyof typeof openerLabels)[];
const offerScopeOptions = Object.keys(offerScopeLabels) as (keyof typeof offerScopeLabels)[];
const afterHandoffOptions = AfterHandoff.options;
const handoffMessageModeOptions = Object.keys(handoffMessageModeLabels) as (keyof typeof handoffMessageModeLabels)[];
const templateOptions = Object.keys(PLAYBOOK_TEMPLATES) as (keyof typeof PLAYBOOK_TEMPLATES)[];
const templateLabels: Record<keyof typeof PLAYBOOK_TEMPLATES, string> = {
  webchat_profile: 'Webchat: perfilar al visitante',
  property_visit: 'Inmueble: agendar visita',
  property_info: 'Inmueble: más información',
};

/** One active version is live; several active ones are a test split. */
function activeBadge(item: VersionItem, activeCount: number) {
  if (!item.is_active) return null;
  return activeCount > 1
    ? { label: 'En prueba', variant: 'secondary' as const }
    : { label: 'Activa', variant: 'default' as const };
}

/** Radiogroup of preset cards: roving tabindex + arrow keys, name/detail split at " — ". */
function PresetRadioGroup({
  label,
  options,
  value,
  onChange,
  labels,
}: {
  label: string;
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  labels: Record<string, string>;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (index: number, delta: number) => {
    const next = (index + delta + options.length) % options.length;
    onChange(options[next]!);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-2 sm:grid-cols-3">
      {options.map((option, index) => {
        const [name, detail] = labels[option]!.split(' — ');
        const selected = value === option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            ref={(el) => { refs.current[index] = el; }}
            onClick={() => onChange(option)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(index, -1); }
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(index, 1); }
            }}
            className={cn(
              'border px-3 py-2 text-left text-sm transition-colors',
              selected ? 'border-foreground bg-card' : 'border-hairline hover:border-muted-foreground',
            )}
          >
            <span className="flex items-center gap-1.5 font-medium">
              {name}
              {selected && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
            </span>
            {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function AssistantTab() {
  const queryClient = useQueryClient();
  const versions = useQuery({
    queryKey: settingsKeys.assistantConfigs,
    queryFn: () => query('assistant_config.list', {}),
  });
  const account = useQuery({
    queryKey: settingsKeys.account,
    queryFn: () => query('account.me', {}),
  });
  const setFirstContact = useMutation({
    mutationFn: (setting: 'auto' | 'off') => command('account.first_contact_set', { setting }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.account }),
  });
  const setLeadRefPolicy = useMutation({
    mutationFn: (policy: 'first' | 'latest') => command('account.lead_ref_policy_set', { policy }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.account }),
  });

  const [knobs, setKnobs] = useState<Knobs>(DEFAULT_ASSISTANT_KNOBS);
  const [playbook, setPlaybook] = useState('default');
  const [template, setTemplate] = useState<string>('none');
  const [activation, setActivation] = useState<'replace' | 'add'>('replace');
  const [overwrite, setOverwrite] = useState<{ config_id: string; version: number } | null>(null);
  const [copiedFrom, setCopiedFrom] = useState<number | null>(null);
  const [saved, setSaved] = useState<{ kind: 'created' | 'overwritten'; version: number } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: settingsKeys.assistantConfigs });

  const create = useMutation({
    mutationFn: () => command('assistant_config.create', { playbook, knobs, activation }),
    onSuccess: (out) => {
      setSaved({ kind: 'created', version: out.version });
      setCopiedFrom(null);
      return refresh();
    },
  });
  const overwriteConfig = useMutation({
    mutationFn: () => {
      if (!overwrite) throw new Error('no overwrite target');
      return command('assistant_config.overwrite', { config_id: overwrite.config_id, knobs });
    },
    onSuccess: (out) => {
      setSaved({ kind: 'overwritten', version: out.version });
      setOverwrite(null);
      setKnobs(DEFAULT_ASSISTANT_KNOBS);
      setPlaybook('default');
      setTemplate('none');
      setCopiedFrom(null);
      return refresh();
    },
  });
  const setActive = useMutation({
    mutationFn: (config_ids: string[]) => command('assistant_config.set_active', { config_ids }),
    onSuccess: refresh,
  });

  if (versions.isPending) {
    return <Skeleton label="Cargando el asistente…" className="h-48" />;
  }
  if (versions.error instanceof ApiError && versions.error.code === 'forbidden') {
    return (
      <p role="alert" className="border border-hairline p-6 text-sm text-muted-foreground">
        Solo el dueño o un admin puede configurar el asistente.
      </p>
    );
  }
  if (versions.isError) {
    return (
      <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
        <p>{friendlyError(versions.error, 'No pudimos cargar las versiones del asistente.')}</p>
        <Button variant="outline" size="sm" onClick={() => void versions.refetch()}>Reintentar</Button>
      </div>
    );
  }

  const items = versions.data?.items ?? [];
  const playbookGroups = new Map<string, VersionItem[]>();
  for (const item of items) {
    const group = playbookGroups.get(item.playbook);
    if (group) group.push(item);
    else playbookGroups.set(item.playbook, [item]);
  }
  const grouped = [...playbookGroups.entries()].sort(([left], [right]) => {
    if (left === 'default') return -1;
    if (right === 'default') return 1;
    return left.localeCompare(right);
  });
  const playbookValid = /^[a-z0-9_]{1,40}$/.test(playbook);
  const playbookHasItems = items.some((item) => item.playbook === playbook);
  const saveError = create.error ?? overwriteConfig.error;
  const handoffMessage = knobs.handoff_message ?? '';
  const handoffMessageMissing = knobs.handoff_message_mode !== 'off' && handoffMessage.trim().length === 0;
  const canSave = (overwrite !== null || playbookValid) && knobs.required_fields.length > 0
    && !handoffMessageMissing && !create.isPending && !overwriteConfig.isPending;

  const applyTemplate = (name: string) => {
    setTemplate(name);
    if (name === 'none') return;
    const key = name as keyof typeof PLAYBOOK_TEMPLATES;
    setPlaybook(key);
    setKnobs(PLAYBOOK_TEMPLATES[key]);
  };
  const editCopy = (item: VersionItem) => {
    setKnobs(item.knobs);
    setPlaybook(item.playbook);
    setTemplate('none');
    setOverwrite(null);
    setCopiedFrom(item.version);
    setActivation('replace');
  };
  const startOverwrite = (item: VersionItem) => {
    setKnobs(item.knobs);
    setPlaybook(item.playbook);
    setTemplate('none');
    setOverwrite({ config_id: item.config_id, version: item.version });
    setCopiedFrom(null);
    setActivation('replace');
  };
  const toggleField = (field: (typeof requiredFields)[number], checked: boolean) => {
    setKnobs((prev) => ({
      ...prev,
      required_fields: checked
        ? [...prev.required_fields, field]
        : prev.required_fields.filter((f) => f !== field),
    }));
  };
  const toggleHandoff = (trigger: (typeof handoffTriggers)[number], checked: boolean) => {
    setKnobs((prev) => ({
      ...prev,
      handoff_on: checked
        ? [...prev.handoff_on, trigger]
        : prev.handoff_on.filter((t) => t !== trigger),
    }));
  };

  return (
    <div className="space-y-10">
      {setActive.error && (
        <p role="alert" className="text-sm text-destructive">
          {friendlyError(setActive.error, 'No pudimos cambiar las versiones activas. Inténtalo de nuevo.')}
        </p>
      )}

      <section aria-labelledby="asistente-primer-contacto-title" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="asistente-primer-contacto-title" className="text-base font-semibold">Primer contacto</h2>
        <div className="space-y-1.5">
          <Label htmlFor="asistente-primer-contacto">Primer contacto</Label>
          <Select
            value={account.data?.account.first_contact ?? 'off'}
            onValueChange={(value) => setFirstContact.mutate(value as 'auto' | 'off')}
            disabled={!account.data || setFirstContact.isPending}
          >
            <SelectTrigger id="asistente-primer-contacto" className="w-full max-w-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Automático</SelectItem>
              <SelectItem value="off">Desactivado</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">
            Desactivado: el asistente solo responde cuando el lead escribe primero.
          </p>
          {setFirstContact.error && (
            <p role="alert" className="text-sm text-destructive">
              {friendlyError(setFirstContact.error, 'No pudimos guardar el primer contacto. Inténtalo de nuevo.')}
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="asistente-referencia-title" className="border-t border-foreground pt-4 space-y-4">
        <h2 id="asistente-referencia-title" className="text-base font-semibold">Referencia del lead</h2>
        <div className="space-y-1.5">
          <Label htmlFor="asistente-referencia">Referencia del lead</Label>
          <Select
            value={account.data?.account.lead_ref_policy ?? 'first'}
            onValueChange={(value) => setLeadRefPolicy.mutate(value as 'first' | 'latest')}
            disabled={!account.data || setLeadRefPolicy.isPending}
          >
            <SelectTrigger id="asistente-referencia" className="w-full max-w-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="first">Conservar la primera fuente</SelectItem>
              <SelectItem value="latest">Usar la última fuente</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">
            Conservar la primera fuente: el lead mantiene la referencia con la que se creó. Usar la última fuente: cada nuevo ingreso actualiza la referencia.
          </p>
          {setLeadRefPolicy.error && (
            <p role="alert" className="text-sm text-destructive">
              {friendlyError(setLeadRefPolicy.error, 'No pudimos guardar la referencia del lead. Inténtalo de nuevo.')}
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="asistente-versiones-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="asistente-versiones-title" className="text-base font-semibold">Versiones</h2>
          <p className="text-sm text-muted-foreground">
            Cada guardado crea una versión. Las conversaciones nuevas se reparten entre las versiones
            en prueba; las existentes no cambian solas.
          </p>
        </div>
        {items.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Todavía no hay versiones: el asistente usa su configuración base.
          </p>
        )}
        {grouped.map(([name, groupItems]) => {
          const activeIds = groupItems.filter((item) => item.is_active).map((item) => item.config_id);
          const activeCount = activeIds.length;
          return (
            <div key={name} className="space-y-2">
              <h3 className="text-sm font-semibold">Playbook: {name}</h3>
              <ul className="divide-y divide-hairline">
                {groupItems.map((item) => {
                  const badge = activeBadge(item, activeCount);
                  return (
                    <li key={item.config_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold">
                          Versión {item.version}
                          {badge && <Badge variant={badge.variant} className="ml-2">{badge.label}</Badge>}
                        </p>
                        <p className="text-xs text-muted-foreground">Creada el {formatDate(item.created_at)}</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={overwriteConfig.isPending}
                          onClick={() => editCopy(item)}
                        >
                          Editar copia
                        </Button>
                        {!item.is_active && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={setActive.isPending}
                              onClick={() => setActive.mutate([item.config_id])}
                            >
                              Activar sola
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={setActive.isPending}
                              onClick={() => setActive.mutate([...activeIds, item.config_id])}
                            >
                              Añadir a prueba
                            </Button>
                          </>
                        )}
                        {item.is_active && activeCount > 1 && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={setActive.isPending}
                            onClick={() => setActive.mutate(activeIds.filter((id) => id !== item.config_id))}
                          >
                            Quitar de prueba
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={overwriteConfig.isPending}
                          onClick={() => startOverwrite(item)}
                        >
                          Sobrescribir
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </section>

      <section aria-labelledby="asistente-form-title" className="border-t border-foreground pt-4 space-y-6">
        <div>
          <h2 id="asistente-form-title" className="text-base font-semibold">
            {overwrite
              ? `Sobrescribir versión ${overwrite.version}`
              : copiedFrom
                ? `Nueva versión (copia de la versión ${copiedFrom})`
                : 'Nueva versión'}
          </h2>
          {overwrite && (
            <p className="text-sm text-muted-foreground">
              Estás editando la versión {overwrite.version}.{' '}
              <Button variant="link" className="h-auto p-0 text-sm" disabled={overwriteConfig.isPending} onClick={() => {
                setOverwrite(null);
                setKnobs(DEFAULT_ASSISTANT_KNOBS);
                setPlaybook('default');
                setTemplate('none');
                setCopiedFrom(null);
              }}>
                Cancelar y empezar una copia nueva
              </Button>
            </p>
          )}
        </div>

        <div className="space-y-8 pb-24">
          {!overwrite && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="asistente-playbook">Playbook</Label>
                <Input
                  id="asistente-playbook"
                  value={playbook}
                  aria-invalid={!playbookValid}
                  onChange={(event) => {
                    setPlaybook(event.target.value);
                    setTemplate('none');
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  Minúsculas, números y guion bajo; hasta 40 caracteres.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="asistente-plantilla">Desde plantilla</Label>
                <Select value={template} onValueChange={applyTemplate}>
                  <SelectTrigger id="asistente-plantilla" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Sin plantilla</SelectItem>
                    {templateOptions.map((name) => (
                      <SelectItem key={name} value={name}>{templateLabels[name]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Rellena el nombre del playbook y los ajustes de la plantilla.
                </p>
              </div>
            </div>
          )}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">Identidad</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="asistente-nombre">Nombre del asistente</Label>
                <Input
                  id="asistente-nombre"
                  value={knobs.agent_name ?? ''}
                  maxLength={60}
                  onChange={(event) => setKnobs((prev) => ({
                    ...prev,
                    agent_name: event.target.value === '' ? null : event.target.value,
                  }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="asistente-presentacion">Presentación</Label>
                <Input
                  id="asistente-presentacion"
                  value={knobs.presentation ?? ''}
                  maxLength={200}
                  onChange={(event) => setKnobs((prev) => ({
                    ...prev,
                    presentation: event.target.value === '' ? null : event.target.value,
                  }))}
                />
                <p className="text-xs text-muted-foreground">
                  {'Variables: {{agent.name}}, {{account.name}}. Vacío usa "asistente virtual de {{account.name}}" (o "{{agent.name}}, asistente virtual de {{account.name}}" si hay nombre).'}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold">Objetivo y tono</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="asistente-objetivo">Objetivo</Label>
                <Select
                  value={knobs.goal}
                  onValueChange={(value) => setKnobs((prev) => ({ ...prev, goal: value as Knobs['goal'] }))}
                >
                  <SelectTrigger id="asistente-objetivo" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {goalOptions.map((goal) => (
                      <SelectItem key={goal} value={goal}>{goalLabels[goal]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="asistente-tono">Tono</Label>
                <Select
                  value={knobs.tone ?? 'country'}
                  onValueChange={(value) => setKnobs((prev) => ({ ...prev, tone: value === 'country' ? null : value as Knobs['tone'] }))}
                >
                  <SelectTrigger id="asistente-tono" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="country">Según país</SelectItem>
                    {toneOptions.map((tone) => (
                      <SelectItem key={tone} value={tone}>{toneLabels[tone]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold">Datos a calificar</h3>
              <p className="text-sm text-muted-foreground">
                El asistente pide estos datos antes de ofrecer horarios o pasar a un agente. Necesita al menos uno.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-2">
              {requiredFields.map((field) => (
                <div key={field} className="flex items-center gap-2">
                  <Switch
                    id={`asistente-campo-${field}`}
                    checked={knobs.required_fields.includes(field)}
                    onCheckedChange={(checked) => toggleField(field, checked)}
                  />
                  <Label htmlFor={`asistente-campo-${field}`}>{requiredFieldLabels[field]}</Label>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold">Inicio y oferta</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="asistente-apertura">Quién escribe primero</Label>
                <Select
                  value={knobs.opener}
                  onValueChange={(value) => setKnobs((prev) => ({ ...prev, opener: value as Knobs['opener'] }))}
                >
                  <SelectTrigger id="asistente-apertura" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {openerOptions.map((opener) => (
                      <SelectItem key={opener} value={opener}>{openerLabels[opener]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="asistente-alcance-oferta">Inmuebles que ofrece</Label>
                <Select
                  value={knobs.offer_scope}
                  onValueChange={(value) => setKnobs((prev) => ({ ...prev, offer_scope: value as Knobs['offer_scope'] }))}
                >
                  <SelectTrigger id="asistente-alcance-oferta" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {offerScopeOptions.map((scope) => (
                      <SelectItem key={scope} value={scope}>{offerScopeLabels[scope]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold">Traspaso a humano</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {handoffTriggers.map((trigger) => (
                <div key={trigger} className="flex items-center gap-2">
                  <Switch
                    id={`asistente-handoff-${trigger}`}
                    checked={knobs.handoff_on.includes(trigger)}
                    onCheckedChange={(checked) => toggleHandoff(trigger, checked)}
                  />
                  <Label htmlFor={`asistente-handoff-${trigger}`}>{handoffLabels[trigger]}</Label>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Siempre pasa a un agente ante temas legales o quejas.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="asistente-handoff-mensaje-modo">Mensaje al derivar</Label>
              <Select
                value={knobs.handoff_message_mode}
                onValueChange={(value) => setKnobs((prev) => ({
                  ...prev,
                  handoff_message_mode: value as Knobs['handoff_message_mode'],
                  ...(value === 'off' ? { handoff_message: null } : {}),
                }))}
              >
                <SelectTrigger id="asistente-handoff-mensaje-modo" className="w-full max-w-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {handoffMessageModeOptions.map((mode) => (
                    <SelectItem key={mode} value={mode}>{handoffMessageModeLabels[mode]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {knobs.handoff_message_mode !== 'off' && (
              <div className="space-y-1">
                <Label htmlFor="asistente-handoff-mensaje">Texto del mensaje</Label>
                <Textarea
                  id="asistente-handoff-mensaje"
                  value={handoffMessage}
                  maxLength={500}
                  placeholder="Una persona de nuestro equipo te contactará en breve con más información."
                  aria-invalid={handoffMessageMissing ? true : undefined}
                  onChange={(event) => setKnobs((prev) => ({
                    ...prev,
                    handoff_message: event.target.value === '' ? null : event.target.value,
                  }))}
                />
                <p className="text-xs text-muted-foreground">
                  {'Variables: {{agent.name}}, {{account.name}}, {{lead.name}}.'}
                </p>
                <div className="flex items-start justify-between gap-3">
                  {handoffMessageMissing && (
                    <p role="alert" className="text-sm text-destructive">
                      Escribe el mensaje para este modo.
                    </p>
                  )}
                  <p className="ml-auto shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                    {handoffMessage.length}/500
                  </p>
                </div>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="asistente-despues-traspaso">Después del traspaso</Label>
              <Select
                value={knobs.after_handoff}
                onValueChange={(value) => setKnobs((prev) => ({
                  ...prev,
                  after_handoff: value as Knobs['after_handoff'],
                }))}
              >
                <SelectTrigger id="asistente-despues-traspaso" className="w-full max-w-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {afterHandoffOptions.map((afterHandoff) => (
                    <SelectItem key={afterHandoff} value={afterHandoff}>
                      {afterHandoffLabels[afterHandoff]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Si sigue escuchando, lee cada mensaje, puede mover o cancelar visitas y te avisa. Usa una llamada al modelo por mensaje.
              </p>
            </div>
          </div>

          <div className="space-y-5">
            <h3 className="text-sm font-semibold">Ritmo y seguimiento</h3>
            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold">Ritmo</legend>
              <PresetRadioGroup
                label="Ritmo"
                options={paceOptions}
                value={knobs.pace}
                onChange={(pace) => setKnobs((prev) => ({ ...prev, pace: pace as Knobs['pace'] }))}
                labels={pacePresetLabels}
              />
              <p className="text-xs text-muted-foreground">
                Límite de respuestas del asistente por lead cada 24 h. Más respuestas, más tokens.
              </p>
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold">Seguimiento</legend>
              <PresetRadioGroup
                label="Seguimiento"
                options={followUpOptions}
                value={knobs.follow_up}
                onChange={(followUp) => setKnobs((prev) => ({ ...prev, follow_up: followUp as Knobs['follow_up'] }))}
                labels={followUpPresetLabels}
              />
              <p className="text-xs text-muted-foreground">
                Si el lead deja de responder, el asistente le escribe de nuevo. Nunca entre las 21:00 y las 9:00 (hora de la cuenta).
              </p>
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold">Agenda</legend>
              <PresetRadioGroup
                label="Agenda"
                options={schedulingOptions}
                value={knobs.scheduling}
                onChange={(scheduling) => setKnobs((prev) => ({ ...prev, scheduling: scheduling as Knobs['scheduling'] }))}
                labels={schedulingPresetLabels}
              />
              <p className="text-xs text-muted-foreground">
                Lo más pronto que el asistente ofrece una visita.
              </p>
              {knobs.goal !== 'book_visit' && (
                <p className="text-xs text-muted-foreground">No aplica: este objetivo no agenda visitas.</p>
              )}
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor="asistente-ofertas">Horarios ofrecidos</Label>
              <Select
                value={knobs.offers}
                onValueChange={(value) => setKnobs((prev) => ({ ...prev, offers: value as Knobs['offers'] }))}
              >
                <SelectTrigger id="asistente-ofertas" className="w-full max-w-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {offersOptions.map((offers) => (
                    <SelectItem key={offers} value={offers}>{offersLabels[offers]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {knobs.goal !== 'book_visit' && (
                <p className="text-xs text-muted-foreground">No aplica: este objetivo no agenda visitas.</p>
              )}
            </div>
          </div>

          {!overwrite && playbookHasItems && (
            <fieldset className="space-y-1">
              <legend className="text-sm font-semibold">Al guardar</legend>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="asistente-activation"
                  checked={activation === 'replace'}
                  onChange={() => setActivation('replace')}
                  className="accent-foreground"
                />
                Reemplazar la activa
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="asistente-activation"
                  checked={activation === 'add'}
                  onChange={() => setActivation('add')}
                  className="accent-foreground"
                />
                Añadir a la prueba actual
              </label>
            </fieldset>
          )}
        </div>

        <div className="sticky bottom-0 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-hairline bg-card py-3">
          {overwrite ? (
            <Button
              variant="destructive"
              disabled={!canSave}
              onClick={() => setConfirmOpen(true)}
            >
              {overwriteConfig.isPending ? 'Sobrescribiendo…' : `Sobrescribir versión ${overwrite.version}`}
            </Button>
          ) : (
            <Button disabled={!canSave} onClick={() => create.mutate()}>
              {create.isPending ? 'Guardando…' : 'Guardar como nueva versión'}
            </Button>
          )}
          {saveError && (
            <p role="alert" className="text-sm text-destructive">
              {friendlyError(saveError, 'No pudimos guardar la configuración. Inténtalo de nuevo.')}
            </p>
          )}
          {saved && (
            <p role="status" className="text-sm text-muted-foreground">
              {saved.kind === 'created' ? `Versión ${saved.version} guardada.` : `Versión ${saved.version} sobrescrita.`}
            </p>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Sobrescribir versión ${overwrite?.version ?? ''}`}
        description="Cada conversación fijada a esta versión continúa desde ahora con la nueva configuración. El asistente conserva los datos guardados (presupuesto, zona, momento, tipo, etapa y visita), pero ya no ve lo que solo se dijo en el chat, como un inmueble que le gustó al lead. Si además hay una prueba en curso, sus resultados mezclarán dos comportamientos. Lo recomendado es crear una nueva versión."
        confirmLabel="Sobrescribir"
        destructive
        onConfirm={() => overwriteConfig.mutate()}
      />
    </div>
  );
}
