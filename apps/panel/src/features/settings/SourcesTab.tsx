import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConnectionSource } from '@temari/contracts';
import { type ReactNode } from 'react';
import { Button } from '../../components/ui/button';
import { Separator } from '../../components/ui/separator';
import { command } from '../../lib/api';
import { EasyBrokerCard } from './EasyBrokerCard';
import { GoogleAdsCard } from './GoogleAdsCard';
import { fetchConnections, friendlyError, settingsKeys } from './keys';
import { OAuthSourceCard } from './OAuthSourceCard';
import { TwilioCard } from './TwilioCard';

const oauthSources: { kind: 'meta_lead_ads' | 'gmail' | 'outlook'; title: string }[] = [
  { kind: 'meta_lead_ads', title: 'Meta Lead Ads' },
  { kind: 'gmail', title: 'Gmail' },
  { kind: 'outlook', title: 'Outlook' },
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
    return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;
  }
  if (isError) {
    return (
      <div role="alert" className="space-y-3 border border-border p-6 text-sm">
        <p>{friendlyError(error, 'No pudimos cargar tus conexiones.')}</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>Reintentar</Button>
      </div>
    );
  }

  const items = data.items;
  const byKind = (kind: ConnectionSource) => items.filter((item) => item.kind === kind);
  const onDisconnect = (kind: ConnectionSource) => () => disconnect.mutate(kind);
  const oauthCard = ({ kind, title }: (typeof oauthSources)[number]) => (
    <OAuthSourceCard
      key={kind}
      kind={kind === 'meta_lead_ads' ? 'meta' : kind}
      title={title}
      items={byKind(kind)}
      busy={disconnect.isPending}
      onDisconnect={onDisconnect(kind)}
    />
  );

  return (
    <div className="space-y-6">
      {disconnect.error && (
        <p role="alert" className="border border-destructive/30 p-3 text-sm text-destructive">
          {friendlyError(disconnect.error, 'No pudimos desconectar la fuente. Inténtalo de nuevo.')}
        </p>
      )}
      <SourceGroup title="Anuncios" description="Capta leads desde campañas y formularios de anuncios.">
        {oauthSources.filter((source) => source.kind === 'meta_lead_ads').map(oauthCard)}
        <GoogleAdsCard
          items={byKind('google_ads')}
          busy={disconnect.isPending}
          onDisconnect={onDisconnect('google_ads')}
        />
      </SourceGroup>
      <Separator />
      <SourceGroup title="Mensajería" description="Escribe a tus leads por WhatsApp y SMS.">
        <TwilioCard
          items={byKind('twilio')}
          busy={disconnect.isPending}
          onDisconnect={onDisconnect('twilio')}
        />
      </SourceGroup>
      <Separator />
      <SourceGroup title="Correo" description="Conecta tus buzones para leer y responder desde Temari.">
        {oauthSources.slice(1).map(oauthCard)}
      </SourceGroup>
      <Separator />
      <SourceGroup title="Propiedades" description="Importa inventario y contactos desde EasyBroker.">
        <EasyBrokerCard
          items={byKind('easybroker')}
          busy={disconnect.isPending}
          onDisconnect={onDisconnect('easybroker')}
        />
      </SourceGroup>
    </div>
  );
}

function SourceGroup({ title, description, children }: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="min-w-0 truncate text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}
