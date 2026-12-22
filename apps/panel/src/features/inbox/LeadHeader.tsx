import { useMutation } from '@tanstack/react-query';
import { CalendarDays, Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError, command } from '../../lib/api';
import { formatDateTime } from '../../lib/dates';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { AssistantBadge, StageBadge } from './badges';
import { AssistantControls } from './AssistantControls';
import { EditVisitDialog } from './BookVisitDialog';
import { LeadStageActions } from './LeadStageActions';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { useVocabulary } from '../inventory/useVocabulary';
import { appointmentTime, propertyTypeLabel, tagLabels, visitOutcomeLabels } from './labels';
import { invalidateLead } from './keys';
import type { Lead } from './types';

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Intl.NumberFormat('es', { maximumFractionDigits: 0 }).format(value);
  }
  return null;
}

function amount(value: number, currency: string | undefined): string {
  if (currency && /^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat('es', {
        style: 'currency',
        currency,
        maximumFractionDigits: 0,
      }).format(value);
    } catch {
      // An unknown currency code still has a readable numeric value.
    }
  }
  return new Intl.NumberFormat('es', { maximumFractionDigits: 0 }).format(value);
}

function budget(qualification: Record<string, unknown> | null): string | null {
  const min = qualification?.budget_min;
  const max = qualification?.budget_max;
  const currency = typeof qualification?.currency === 'string' ? qualification.currency : undefined;
  if (typeof min === 'number' && typeof max === 'number') {
    return `${amount(min, currency)} – ${amount(max, currency)}`;
  }
  if (typeof min === 'number') return `desde ${amount(min, currency)}`;
  if (typeof max === 'number') return `hasta ${amount(max, currency)}`;
  return null;
}

function title(lead: Lead): string {
  return lead.name?.trim() || lead.primary_phone || lead.primary_email || 'Lead sin nombre';
}

export function LeadHeader({ lead }: { lead: Lead }) {
  const { label: vocabularyLabel } = useVocabulary();
  const [copied, setCopied] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const now = Date.now();
  const upcoming = lead.appointments.find((item) => new Date(item.starts_at).getTime() >= now);
  const past = lead.appointments.filter((item) => new Date(item.starts_at).getTime() < now);
  const cancel = useMutation({
    mutationFn: () => command('appointment.cancel', {
      activity_id: upcoming?.id ?? '',
      reason: 'Cancelada desde el panel',
    }),
    onSuccess: async () => {
      setCancelOpen(false);
      await invalidateLead(lead.id);
    },
  });

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const outcome = useMutation({
    mutationFn: (input: { activity_id: string; outcome: 'held' | 'no_show' }) =>
      command('appointment.outcome', input),
    onSuccess: () => invalidateLead(lead.id),
  });

  const untag = useMutation({
    mutationFn: (tag: Lead['tags'][number]) =>
      command('conversation.untag', { lead_id: lead.id, tag }),
    onSuccess: () => invalidateLead(lead.id),
  });

  const propertyType = text(lead.qualification?.property_type);
  const qualification = [
    { label: 'Presupuesto', value: budget(lead.qualification) },
    { label: 'Zona', value: text(lead.qualification?.zone) },
    { label: 'Plazo', value: text(lead.qualification?.timing) },
    {
      label: 'Tipo de propiedad',
      value: propertyType ? propertyTypeLabel(propertyType, vocabularyLabel) : null,
    },
  ];
  const filledQualification = qualification.filter((item) => item.value !== null);
  const hasQualification = filledQualification.length > 0;

  function copy(value: string) {
    void navigator.clipboard?.writeText(value).then(() => setCopied(value));
  }

  return (
    <header className="shrink-0 space-y-3 border-b border-foreground bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <h2 className="font-display text-2xl font-extrabold leading-tight tracking-[-0.02em]">
            {title(lead)}
          </h2>
          <div className="flex flex-wrap gap-1.5">
            <StageBadge stage={lead.stage} />
            <AssistantBadge state={lead.assistant_state} />
          </div>
          {lead.tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {lead.tags.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1">
                  <Badge variant={tag === 'legal' ? 'secondary' : 'destructive'}>{tagLabels[tag]}</Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={untag.isPending}
                    aria-label={`Resolver ${tagLabels[tag]}`}
                    onClick={() => untag.mutate(tag)}
                  >
                    Resolver
                  </Button>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className={`flex flex-wrap justify-end gap-2 ${lead.assistant_state === 'handoff' ? 'items-start' : 'items-center'}`}>
          <AssistantControls lead={lead} />
          <span aria-hidden="true" className="h-5 w-px self-center bg-hairline" />
          <LeadStageActions lead={lead} hasUpcoming={Boolean(upcoming)} />
        </div>
      </div>

      {lead.handoff_note && (
        <div className="space-y-1 border border-hairline bg-card p-3">
          <p className="font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
            Nota del asistente ·{' '}
            <time dateTime={lead.handoff_note.at} className="tabular-nums">
              {formatDateTime(lead.handoff_note.at)}
            </time>
          </p>
          <div
            tabIndex={0}
            role="region"
            aria-label="Texto de la nota del asistente"
            className="max-h-[7.5rem] max-w-prose overflow-y-auto whitespace-pre-wrap break-words text-sm"
          >
            {lead.handoff_note.text}
          </div>
        </div>
      )}

      {lead.contacts.length > 0 ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {lead.contacts.map((contact) => (
            <span key={contact.id} className="inline-flex items-center gap-1">
              <span className="text-muted-foreground">{contact.value}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Copiar ${contact.value}`}
                onClick={() => copy(contact.value)}
              >
                {copied === contact.value ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </Button>
            </span>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Sin contactos</p>
      )}

      {hasQualification ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
          {filledQualification.map((item) => (
            <div key={item.label}>
              <dt className="text-xs text-muted-foreground">{item.label}</dt>
              <dd className="font-medium">{item.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">Sin datos de calificación aún</p>
      )}

      {(upcoming || past.length > 0) && (
        <div className="divide-y divide-hairline border border-hairline bg-background">
          {upcoming && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="inline-flex items-center gap-2">
                <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
                <span>
                  Cita: {appointmentTime(upcoming.starts_at)}
                  {upcoming.property_name ? ` · Propiedad: ${upcoming.property_name}` : ''}
                  {upcoming.note ? ` · ${upcoming.note}` : ''}
                </span>
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <EditVisitDialog leadId={lead.id} appointment={upcoming} />
                <Button variant="outline" size="sm" onClick={() => setCancelOpen(true)}>
                  Cancelar cita
                </Button>
              </div>
            </div>
          )}
          {past.map((item) => {
            const pending = outcome.isPending && outcome.variables?.activity_id === item.id;
            return (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
              >
                <span className="inline-flex items-center gap-2">
                  <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
                  <span>
                    Cita: {appointmentTime(item.starts_at)}
                    {item.property_name ? ` · Propiedad: ${item.property_name}` : ''}
                    {item.note ? ` · ${item.note}` : ''}
                  </span>
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">¿Cómo fue la visita?</span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={outcome.isPending}
                    onClick={() => outcome.mutate({ activity_id: item.id, outcome: 'held' })}
                  >
                    {pending && outcome.variables?.outcome === 'held'
                      ? 'Guardando…'
                      : visitOutcomeLabels.held}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={outcome.isPending}
                    onClick={() => outcome.mutate({ activity_id: item.id, outcome: 'no_show' })}
                  >
                    {pending && outcome.variables?.outcome === 'no_show'
                      ? 'Guardando…'
                      : visitOutcomeLabels.no_show}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {cancel.isError && <p role="alert" className="text-xs text-destructive">No se pudo cancelar la cita.</p>}
      {untag.isError && <p role="alert" className="text-xs text-destructive">No se pudo quitar la etiqueta.</p>}
      {outcome.isError && (
        <p role="alert" className="text-xs text-destructive">
          {outcome.error instanceof ApiError && outcome.error.code === 'forbidden'
            ? 'No tienes permiso para registrar el resultado de la visita.'
            : 'No se pudo registrar el resultado de la visita.'}
        </p>
      )}

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancelar cita"
        description="La cita se cancelará y el lead dejará de verla como próxima."
        confirmLabel="Sí, cancelar cita"
        destructive
        onConfirm={() => cancel.mutate()}
      />
    </header>
  );
}
