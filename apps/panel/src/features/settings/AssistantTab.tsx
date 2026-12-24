import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_ASSISTANT_KNOBS,
  type AssistantKnobs as Knobs,
  type FollowUpPreset,
  type HandoffTrigger,
  type accountMe,
} from '@temari/contracts';
import { useState } from 'react';
import { Link } from 'react-router';
import type { z } from 'zod';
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
import { Switch } from '../../components/ui/switch';
import { command, query } from '../../lib/api';
import { assistantProfiles, matchingProfile, type AssistantProfile } from './assistantProfiles';
import { PresetRadioGroup, ProfileRadioGroup } from './assistantRadioGroups';
import { friendlyError, isForbidden, settingsKeys } from './keys';
import {
  followUpPresetLabels,
  handoffLabels,
  handoffTriggers,
  toneLabels,
} from './labels';

type AccountData = z.output<typeof accountMe.output>;
type Edits = Partial<Knobs>;

const toneOptions = Object.keys(toneLabels) as (keyof typeof toneLabels)[];
const followUpOptions = Object.keys(followUpPresetLabels) as FollowUpPreset[];
const CUSTOM_FOLLOW_UP = 'custom';

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null) return false;
  if (typeof left !== 'object' || typeof right !== 'object') return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function hasKnobChanges(edits: Edits, base: Knobs): boolean {
  return Object.entries(edits).some(([key, value]) =>
    !sameValue(value, base[key as keyof Knobs]));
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

  const [edits, setEdits] = useState<Edits>({});
  const [firstContactEdit, setFirstContactEdit] = useState<'auto' | 'off' | null>(null);
  const [humanReplyEdit, setHumanReplyEdit] = useState<'stop_assistant' | 'require_stop' | null>(null);
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: async () => {
      // Re-read live knobs at save time so API-side tuning survives this panel save.
      const fresh = await query('assistant_config.list', {});
      queryClient.setQueryData(settingsKeys.assistantConfigs, fresh);
      const activeDefault = fresh.items.filter((item) => item.playbook === 'default' && item.is_active);
      if (activeDefault.length > 1) return 'split' as const;
      const hasActiveDefault = activeDefault.length > 0;
      const base = activeDefault[0]?.knobs ?? DEFAULT_ASSISTANT_KNOBS;

      const nextFirstContact = firstContactEdit;
      if (
        nextFirstContact !== null
        && account.data
        && nextFirstContact !== account.data.account.first_contact
      ) {
        const setting = nextFirstContact;
        await command('account.first_contact_set', { setting });
        queryClient.setQueryData<AccountData>(settingsKeys.account, (current) =>
          current
            ? { ...current, account: { ...current.account, first_contact: setting } }
            : current);
        setFirstContactEdit(null);
      }

      const nextHumanReply = humanReplyEdit;
      if (
        nextHumanReply !== null
        && account.data
        && nextHumanReply !== account.data.account.human_reply
      ) {
        const setting = nextHumanReply;
        await command('account.human_reply_set', { setting });
        queryClient.setQueryData<AccountData>(settingsKeys.account, (current) =>
          current
            ? { ...current, account: { ...current.account, human_reply: setting } }
            : current);
        setHumanReplyEdit(null);
      }

      const merged: Knobs = { ...base, ...edits };
      if (typeof merged.agent_name === 'string' && merged.agent_name.trim() === '') {
        merged.agent_name = null;
      }
      if (!hasActiveDefault || hasKnobChanges(edits, base)) {
        await command('assistant_config.create', {
          playbook: 'default',
          knobs: merged,
          activation: 'replace',
        });
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: settingsKeys.assistantConfigs }),
        queryClient.invalidateQueries({ queryKey: settingsKeys.account }),
      ]);
      return 'saved' as const;
    },
    onSuccess: (result) => {
      if (result === 'split') return;
      setEdits({});
      setSaved(true);
    },
  });

  const clearStatus = () => {
    setSaved(false);
    save.reset();
  };

  if (versions.isPending || account.isPending) {
    return <Skeleton label="Cargando el asistente…" className="h-48" />;
  }
  if (isForbidden(versions.error) || isForbidden(account.error)) {
    return (
      <p role="alert" className="border border-hairline p-6 text-sm text-muted-foreground">
        Solo el dueño o un admin puede configurar el asistente.
      </p>
    );
  }
  if (versions.isError || account.isError) {
    return (
      <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
        <p>{friendlyError(versions.error ?? account.error, 'No pudimos cargar las versiones del asistente.')}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void versions.refetch();
            void account.refetch();
          }}
        >
          Reintentar
        </Button>
      </div>
    );
  }
  if (!versions.data || !account.data) {
    return <Skeleton label="Cargando el asistente…" className="h-48" />;
  }

  const items = versions.data.items;
  const activeDefault = items.filter((item) => item.playbook === 'default' && item.is_active);
  const isSplit = activeDefault.length > 1;
  const liveKnobs = activeDefault[0]?.knobs ?? DEFAULT_ASSISTANT_KNOBS;
  const effective: Knobs = { ...liveKnobs, ...edits };
  const selectedProfile = matchingProfile(effective);
  const openerLeads = effective.opener === 'lead';
  const fieldsDisabled = isSplit || save.isPending;

  const hasLiveCustomFollowUp = liveKnobs.follow_up_custom !== null;
  const followUpValue = effective.follow_up_custom !== null ? CUSTOM_FOLLOW_UP : effective.follow_up;
  const followUpLabelsForGroup: Record<string, string> = { ...followUpPresetLabels };
  const followUpOptionsForGroup: string[] = [...followUpOptions];
  if (hasLiveCustomFollowUp) {
    followUpOptionsForGroup.push(CUSTOM_FOLLOW_UP);
    followUpLabelsForGroup[CUSTOM_FOLLOW_UP] = 'Personalizado (API)';
  }

  const firstContactBase = account.data.account.first_contact;
  const firstContactValue = firstContactEdit ?? firstContactBase;
  const firstContactReasonId = 'asistente-primer-contacto-razon';
  const humanReplyBase = account.data.account.human_reply;
  const humanReplyValue = humanReplyEdit ?? humanReplyBase;
  const hasActiveDefault = activeDefault.length > 0;
  const hasChanges = hasKnobChanges(edits, liveKnobs)
    || firstContactValue !== firstContactBase
    || humanReplyValue !== humanReplyBase;
  const canSave = !isSplit && (hasChanges || !hasActiveDefault) && !save.isPending;

  const applyProfile = (profile: AssistantProfile) => {
    clearStatus();
    setEdits((prev) => ({
      ...prev,
      goal: profile.goal,
      opener: profile.opener,
      offer_scope: profile.offer_scope,
    }));
  };
  const edit = (patch: Edits) => {
    clearStatus();
    setEdits((prev) => ({ ...prev, ...patch }));
  };
  const toggleHandoff = (trigger: HandoffTrigger, checked: boolean) => {
    clearStatus();
    const next = checked
      ? [...effective.handoff_on, trigger]
      : effective.handoff_on.filter((item) => item !== trigger);
    setEdits((prev) => ({ ...prev, handoff_on: next }));
  };
  const changeFollowUp = (value: string) => {
    clearStatus();
    if (value === CUSTOM_FOLLOW_UP) {
      setEdits((prev) => {
        const next = { ...prev };
        delete next.follow_up;
        delete next.follow_up_custom;
        return next;
      });
      return;
    }
    setEdits((prev) => ({
      ...prev,
      follow_up: value as FollowUpPreset,
      follow_up_custom: null,
    }));
  };

  return (
    <div className="space-y-8">
      {isSplit && (
        <div className="space-y-2 border border-hairline p-4 text-sm">
          <p role="alert" className="text-destructive">
            Tienes una prueba con varias versiones activas. Termínala por API o MCP para editar aquí.
          </p>
          <Link to="/ajustes/agente" className="text-primary underline underline-offset-4">
            Ir a API y MCP
          </Link>
        </div>
      )}

      <section aria-labelledby="asistente-perfil-title" className="border-t border-foreground pt-4 space-y-3">
        <h2 id="asistente-perfil-title" className="text-base font-semibold">Perfil</h2>
        <ProfileRadioGroup
          profiles={assistantProfiles}
          value={selectedProfile}
          onChange={applyProfile}
          disabled={fieldsDisabled}
        />
        {!selectedProfile && !isSplit && (
          <p className="text-sm text-muted-foreground">
            Configuración personalizada desde la API o MCP. Elegir un perfil cambia el objetivo, quién escribe primero y qué inmuebles ofrece; lo demás se conserva.
          </p>
        )}
      </section>

      <section aria-labelledby="asistente-basicos-title" className="space-y-6 border-t border-foreground pt-4">
        <h2 id="asistente-basicos-title" className="text-base font-semibold">Ajustes básicos</h2>
        <div className="space-y-1.5">
          <Label htmlFor="asistente-nombre">Nombre del asistente</Label>
          <Input
            id="asistente-nombre"
            className="max-w-sm"
            value={effective.agent_name ?? ''}
            maxLength={60}
            disabled={fieldsDisabled}
            aria-describedby="asistente-nombre-ayuda"
            onChange={(event) => {
              const value = event.target.value;
              edit({ agent_name: value === '' ? null : value });
            }}
          />
          <p id="asistente-nombre-ayuda" className="text-xs text-muted-foreground">
            Opcional. Sin nombre, se presenta como asistente virtual.
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="asistente-tono">Tono</Label>
          <Select
            value={effective.tone ?? 'country'}
            onValueChange={(value) => {
              edit({ tone: value === 'country' ? null : value as Knobs['tone'] });
            }}
            disabled={fieldsDisabled}
          >
            <SelectTrigger id="asistente-tono" className="w-full max-w-sm">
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

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Seguimiento</legend>
          <PresetRadioGroup
            label="Seguimiento"
            options={followUpOptionsForGroup}
            value={followUpValue}
            onChange={changeFollowUp}
            labels={followUpLabelsForGroup}
            disabled={fieldsDisabled}
          />
          {hasLiveCustomFollowUp && effective.follow_up_custom === null && (
            <p className="text-xs text-muted-foreground">
              Al guardar, este ajuste reemplaza las horas definidas por API.
            </p>
          )}
        </fieldset>

        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Switch
              id="asistente-primer-contacto"
              checked={openerLeads ? false : firstContactValue === 'auto'}
              disabled={fieldsDisabled || openerLeads}
              aria-describedby={openerLeads ? firstContactReasonId : undefined}
              onCheckedChange={(checked) => {
                clearStatus();
                setFirstContactEdit(checked ? 'auto' : 'off');
              }}
            />
            <Label htmlFor="asistente-primer-contacto">Escribir primero a los leads nuevos</Label>
          </div>
          {openerLeads && (
            <p id={firstContactReasonId} className="text-xs text-muted-foreground">
              Este perfil espera a que el lead escriba.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="asistente-respuesta-humana">Cuando una persona escribe al lead</Label>
          <Select
            value={humanReplyValue}
            onValueChange={(value) => {
              clearStatus();
              setHumanReplyEdit(value as 'stop_assistant' | 'require_stop');
            }}
            disabled={fieldsDisabled}
          >
            <SelectTrigger id="asistente-respuesta-humana" className="w-full max-w-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="stop_assistant">El asistente se detiene solo</SelectItem>
              <SelectItem value="require_stop">Hay que detener al asistente antes</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Pasar a un humano si…</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {handoffTriggers.map((trigger) => (
              <div key={trigger} className="flex items-center gap-2">
                <Switch
                  id={`asistente-handoff-${trigger}`}
                  checked={effective.handoff_on.includes(trigger)}
                  disabled={fieldsDisabled}
                  onCheckedChange={(checked) => toggleHandoff(trigger, checked)}
                />
                <Label htmlFor={`asistente-handoff-${trigger}`}>{handoffLabels[trigger]}</Label>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Si no activas quejas o preguntas legales, el asistente responde con tu conocimiento y pasa a un agente cuando no encuentra la respuesta. Una amenaza legal o una petición sobre datos personales siempre pasa a un agente.
          </p>
        </fieldset>
      </section>

      <div className="sticky -bottom-6 space-y-2 border-t border-hairline bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="button" disabled={!canSave} onClick={() => save.mutate()}>
            {save.isPending ? 'Guardando…' : 'Guardar'}
          </Button>
          {save.error && (
            <p role="alert" className="text-sm text-destructive">
              {friendlyError(save.error, 'No pudimos guardar todos los cambios. Inténtalo de nuevo.')}
            </p>
          )}
          {saved && (
            <p role="status" className="text-sm text-muted-foreground">
              Cambios guardados.
            </p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">Se aplica a las conversaciones nuevas.</p>
      </div>

      <p className="text-sm text-muted-foreground">
        ¿Necesitas más control? Horas exactas, límites, versiones y pruebas se ajustan por API o MCP.{' '}
        <Link to="/ajustes/agente" className="text-primary underline underline-offset-4">
          Ir a API y MCP
        </Link>
      </p>
    </div>
  );
}
