import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { MessageChannel } from '@temari/contracts';
import { Link } from 'react-router';
import { query } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { LeadHeader } from './LeadHeader';
import { OptOutActions } from './OptOutActions';
import { Timeline } from './Timeline';
import { useLeadMessages } from './useLeadMessages';
import { leadKeys } from './keys';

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
    return <p role="status" className="p-6 text-sm text-muted-foreground">Cargando lead…</p>;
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
        <div role="status" className="shrink-0 border-b border-destructive px-4 py-2 text-sm text-destructive">
          Este lead dio de baja. No se le enviarán mensajes.
        </div>
      )}
      {lead.opt_out_requested && lead.assistant_state !== 'opted_out' && (
        <div role="status" className="shrink-0 space-y-2 border-b border-destructive px-4 py-2 text-sm">
          <p className="text-destructive">El lead pidió no recibir más mensajes.</p>
          <OptOutActions leadId={lead.id} />
        </div>
      )}
      <Timeline
        key={`timeline:${leadId}`}
        result={messages}
        channel={channel}
        search={search}
        onChannelChange={setChannel}
        onSearchChange={setSearch}
      />
    </div>
  );
}
