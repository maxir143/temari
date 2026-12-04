import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConnectionSource } from '@temari/contracts';
import { Button } from '../../components/ui/button';
import { command } from '../../lib/api';
import { GoogleAdsCard } from './GoogleAdsCard';
import { fetchConnections, friendlyError, settingsKeys } from './keys';
import { OAuthSourceCard } from './OAuthSourceCard';
import { TwilioCard } from './TwilioCard';

const oauthSources: { kind: 'meta_lead_ads' | 'gmail' | 'outlook'; title: string; description: string }[] = [
  {
    kind: 'meta_lead_ads',
    title: 'Meta Lead Ads',
    description: 'Conecta las páginas de tu negocio para recibir leads de Facebook e Instagram.',
  },
  { kind: 'gmail', title: 'Gmail', description: 'Conecta tu buzón para leer y responder desde Temari.' },
  { kind: 'outlook', title: 'Outlook', description: 'Conecta tu buzón de Microsoft para leer y responder desde Temari.' },
];

export function SourcesTab() {
  const queryClient = useQueryClient();
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: settingsKeys.connections,
    queryFn: fetchConnections,
  });

  const disconnect = useMutation({
    mutationFn: async (kind: ConnectionSource) => {
      const ids = (data?.items ?? [])
        .filter((item) => item.kind === kind && item.status === 'active')
        .map((item) => item.id);
      for (const id of ids) await command('connection.disable', { connection_id: id });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKeys.connections }),
  });

  if (isPending) {
    return <div aria-busy="true" className="h-48 animate-pulse rounded-lg bg-muted" />;
  }
  if (isError) {
    return (
      <div role="alert" className="space-y-3 rounded-lg border p-6 text-sm">
        <p>{friendlyError(error, 'No pudimos cargar tus conexiones.')}</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>Reintentar</Button>
      </div>
    );
  }

  const items = data.items;
  const byKind = (kind: ConnectionSource) => items.filter((item) => item.kind === kind);
  const onDisconnect = (kind: ConnectionSource) => () => disconnect.mutate(kind);

  return (
    <div className="space-y-4">
      {disconnect.error && (
        <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
          {friendlyError(disconnect.error, 'No pudimos desconectar la fuente. Inténtalo de nuevo.')}
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {oauthSources.map(({ kind, title, description }) => (
          <OAuthSourceCard
            key={kind}
            kind={kind === 'meta_lead_ads' ? 'meta' : kind}
            title={title}
            description={description}
            items={byKind(kind)}
            busy={disconnect.isPending}
            onDisconnect={onDisconnect(kind)}
          />
        ))}
        <GoogleAdsCard
          items={byKind('google_ads')}
          busy={disconnect.isPending}
          onDisconnect={onDisconnect('google_ads')}
        />
        <TwilioCard
          items={byKind('twilio')}
          busy={disconnect.isPending}
          onDisconnect={onDisconnect('twilio')}
        />
      </div>
    </div>
  );
}
