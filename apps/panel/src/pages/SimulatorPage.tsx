import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { AssistantControls } from '../features/inbox/AssistantControls';
import { AssistantBadge, StageBadge } from '../features/inbox/badges';
import { Timeline } from '../features/inbox/Timeline';
import { useLeadMessages } from '../features/inbox/useLeadMessages';
import { leadKeys } from '../features/inbox/keys';
import { query } from '../lib/api';
import { LeadPicker, leadTitle } from '../features/simulator/LeadPicker';
import { SimulatorComposer } from '../features/simulator/SimulatorComposer';
import { useSimulatorConnection } from '../features/simulator/useSimulatorConnection';

export function SimulatorPage() {
  const [leadId, setLeadId] = useState('');
  const simulator = useSimulatorConnection();
  const lead = useQuery({
    queryKey: leadKeys.get(leadId),
    queryFn: () => query('lead.get', { lead_id: leadId }),
    enabled: Boolean(leadId),
  });
  const messages = useLeadMessages(leadId);

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <header className="shrink-0 space-y-1">
        <h1 className="font-display text-2xl font-normal">Simulador de lead</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Prueba el flujo de conversación como si fueras el lead. Los mensajes que escribas aquí
          entran por el canal simulado y el asistente los ve igual que los de un proveedor real.
          Solo se aceptan contactos de prueba reservados.
        </p>
      </header>

      {simulator.isPending && (
        <p role="status" className="text-sm text-muted-foreground">Cargando canal simulado…</p>
      )}
      {simulator.isError && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">No pudimos cargar los canales.</p>
          <Button variant="outline" onClick={simulator.refetch}>Reintentar</Button>
        </div>
      )}
      {!simulator.isPending && !simulator.isError && !simulator.connection && (
        <div className="flex flex-wrap items-center gap-3 border border-border bg-card p-3">
          <p className="text-sm text-muted-foreground">
            Tu cuenta aún no tiene un canal simulado. Créalo para empezar.
          </p>
          <Button
            disabled={simulator.create.isPending}
            onClick={() => simulator.create.mutate()}
          >
            {simulator.create.isPending ? 'Creando…' : 'Crear canal simulado'}
          </Button>
          {simulator.create.isError && (
            <p role="alert" className="text-sm text-destructive">No se pudo crear el canal simulado.</p>
          )}
        </div>
      )}

      <LeadPicker selectedId={leadId} onSelect={setLeadId} />

      {!leadId && (
        <p className="p-6 text-center font-display text-lg italic text-muted-foreground">
          Selecciona un lead para ver la conversación y responder como él.
        </p>
      )}

      {leadId && lead.isPending && (
        <p role="status" className="p-6 text-sm text-muted-foreground">Cargando lead…</p>
      )}
      {lead.isError && (
        <div className="space-y-2 p-6">
          <p role="alert" className="text-sm text-destructive">No pudimos cargar el lead.</p>
          <Button variant="outline" onClick={() => void lead.refetch()}>Reintentar</Button>
        </div>
      )}
      {lead.data && (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{leadTitle(lead.data)}</span>
              <span className="text-sm text-muted-foreground">
                {lead.data.primary_phone || lead.data.primary_email || 'Sin contacto'}
              </span>
              <StageBadge stage={lead.data.stage} />
              <AssistantBadge state={lead.data.assistant_state} />
            </div>
            <AssistantControls lead={lead.data} />
          </div>
          <Timeline key={`timeline:${leadId}`} result={messages} />
          <SimulatorComposer key={`composer:${leadId}`} leadId={leadId} />
        </div>
      )}
    </div>
  );
}
