import { useMutation } from '@tanstack/react-query';
import { CalendarDays, Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { command } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { AssistantBadge, StageBadge } from './badges';
import { AssistantControls } from './AssistantControls';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { appointmentTime } from './labels';
import { invalidateLead } from './keys';
import type { Lead } from './types';

function text(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Intl.NumberFormat('es', { maximumFractionDigits: 0 }).format(value);
  }
  return '—';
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

function budget(qualification: Record<string, unknown> | null): string {
  const min = qualification?.budget_min;
  const max = qualification?.budget_max;
  const currency = typeof qualification?.currency === 'string' ? qualification.currency : undefined;
  if (typeof min === 'number' && typeof max === 'number') {
    return `${amount(min, currency)} – ${amount(max, currency)}`;
  }
  if (typeof min === 'number') return `desde ${amount(min, currency)}`;
  if (typeof max === 'number') return `hasta ${amount(max, currency)}`;
  return '—';
}

function title(lead: Lead): string {
  return lead.name?.trim() || lead.primary_phone || lead.primary_email || 'Lead sin nombre';
}

export function LeadHeader({ lead }: { lead: Lead }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const appointment = lead.appointments.find((item) => new Date(item.starts_at).getTime() >= Date.now());
  const cancel = useMutation({
    mutationFn: () => command('appointment.cancel', {
      activity_id: appointment?.id ?? '',
      reason: 'Cancelada desde el panel',
    }),
    onSuccess: async () => {
      setCancelOpen(false);
      await invalidateLead(lead.id);
    },
  });

  function copy(value: string) {
    void navigator.clipboard?.writeText(value).then(() => setCopied(value));
  }

  return (
    <header className="shrink-0 space-y-3 border-b border-foreground bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <h2 className="font-display text-2xl font-normal leading-tight">{title(lead)}</h2>
          <div className="flex flex-wrap gap-1.5">
            <StageBadge stage={lead.stage} />
            <AssistantBadge state={lead.assistant_state} />
          </div>
        </div>
        <AssistantControls lead={lead} />
      </div>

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

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted-foreground">Presupuesto</dt>
          <dd className="font-medium">{budget(lead.qualification)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Zona</dt>
          <dd className="font-medium">{text(lead.qualification?.zone)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Plazo</dt>
          <dd className="font-medium">{text(lead.qualification?.timing)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Tipo de propiedad</dt>
          <dd className="font-medium">{text(lead.qualification?.property_type)}</dd>
        </div>
      </dl>

      {appointment && (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-border bg-background px-3 py-2 text-sm">
          <span className="inline-flex items-center gap-2">
            <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>
              Cita: {appointmentTime(appointment.starts_at)}
              {appointment.note ? ` · ${appointment.note}` : ''}
            </span>
          </span>
          <Button variant="outline" size="sm" onClick={() => setCancelOpen(true)}>
            Cancelar cita
          </Button>
        </div>
      )}
      {cancel.isError && <p role="alert" className="text-xs text-destructive">No se pudo cancelar la cita.</p>}

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Cancelar cita"
        description="La cita se cancelará y el lead dejará de verla como próxima."
        confirmLabel="Cancelar cita"
        destructive
        onConfirm={() => cancel.mutate()}
      />
    </header>
  );
}
