import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { MessageChannel } from '@temari/contracts';
import { Link } from 'react-router';
import { query } from '../../lib/api';
import { formatDateTime } from '../../lib/dates';
import { Button } from '../../components/ui/button';
import { AssistantAvatar } from './AssistantAvatar';
import { callDirections, takeoverLeadCopy } from './labels';
import { LeadHeader } from './LeadHeader';
import { OptOutActions } from './OptOutActions';
import { Timeline } from './Timeline';
import { useLeadMessages } from './useLeadMessages';
import { leadKeys } from './keys';
import type { LeadCall } from './types';

function CallList({ calls }: { calls: LeadCall[] }) {
  if (calls.length === 0) return null;
  return (
    <section className="shrink-0 space-y-1 border-b border-hairline px-4 py-2">
      <h3 className="text-xs font-medium text-muted-foreground">Llamadas</h3>
      <ul className="max-h-40 divide-y divide-hairline overflow-y-auto text-sm">
        {calls.map((call) => (
          <li key={call.activity_id} className="flex flex-wrap gap-x-2 py-1">
            <span>{formatDateTime(call.started_at)}</span>
            {call.direction && (
              <span className="text-muted-foreground">{callDirections[call.direction]}</span>
            )}
            {call.performed_by && <span className="text-muted-foreground">{call.performed_by}</span>}
            {call.duration_seconds !== null && (
              <span className="text-muted-foreground">
                {call.duration_seconds < 60 ? '<1 min' : `${Math.round(call.duration_seconds / 60)} min`}
              </span>
            )}
            {call.note && <span className="basis-full">{call.note}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function LeadDetail({ leadId }: { leadId: string }) {
  const leadQuery = useQuery({
    queryKey: leadKeys.get(leadId),
    queryFn: () => query('lead.get', { lead_id: leadId }),
  });
  const [channel, setChannel] = useState<MessageChannel | undefined>();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const messages = useLeadMessages(leadId, {
    channel,
    search: debounced || undefined,
  });
  const lead = leadQuery.data;

  if (leadQuery.isPending) {
    return (
      <div role="status" aria-busy="true" className="flex h-full min-h-0 flex-col">
        <span className="sr-only">Cargando lead…</span>
        <div aria-hidden="true" className="flex h-full min-h-0 animate-pulse flex-col">
          <div className="shrink-0 space-y-3 border-b border-foreground p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-2">
                <div className="h-7 w-56 bg-foreground/10" />
                <div className="flex gap-1.5">
                  <div className="h-5 w-24 bg-foreground/10" />
                  <div className="h-5 w-32 bg-foreground/10" />
                </div>
              </div>
              <div className="h-8 w-28 bg-foreground/10" />
            </div>
            <div className="h-5 w-72 max-w-full bg-foreground/10" />
            <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="space-y-1">
                  <div className="h-3 w-16 bg-foreground/10" />
                  <div className="h-4 w-20 bg-foreground/10" />
                </div>
              ))}
            </div>
          </div>
          <div className="flex shrink-0 items-center justify-between border-b border-hairline px-1 py-2">
            <div className="h-4 w-24 bg-foreground/10" />
            <div className="flex gap-2">
              <div className="h-8 w-56 bg-foreground/10" />
              <div className="h-8 w-36 bg-foreground/10" />
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-hidden p-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className={i % 2 === 0 ? 'flex justify-start' : 'flex justify-end'}>
                <div className="h-16 w-2/3 max-w-[85%] bg-foreground/10" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
  if (leadQuery.isError || !lead) {
    return (
      <div className="space-y-2 p-6">
        <p role="alert" className="text-sm text-muted-foreground">No encontramos este lead.</p>
        <Button asChild variant="outline">
          <Link to="/">Volver a la bandeja</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <LeadHeader lead={lead} />
      {lead.assistant_state === 'opted_out' && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-destructive px-4 py-2 text-sm text-destructive"
        >
          <p>Este lead dio de baja. No se le enviarán mensajes.</p>
          <OptOutActions leadId={lead.id} optedOut />
        </div>
      )}
      {lead.opt_out_requested && lead.assistant_state !== 'opted_out' && (
        <div role="status" className="shrink-0 space-y-2 border-b border-destructive px-4 py-2 text-sm">
          <p className="text-destructive">El lead pidió no recibir más mensajes.</p>
          <OptOutActions leadId={lead.id} />
        </div>
      )}
      <CallList calls={lead.calls} />
      <Timeline
        key={`timeline:${leadId}`}
        result={messages}
        leadName={lead.name}
        channel={channel}
        search={search}
        onChannelChange={setChannel}
        onSearchChange={setSearch}
      />
      {(lead.assistant_state === 'handoff' || lead.assistant_state === 'paused') && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-t border-hairline bg-card px-4 py-3 text-sm text-muted-foreground"
        >
          <AssistantAvatar mood="resting" className="size-4 shrink-0" />
          <p>{takeoverLeadCopy}</p>
        </div>
      )}
    </div>
  );
}
