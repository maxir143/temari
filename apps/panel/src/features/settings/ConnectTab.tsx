import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Skeleton } from '../../components/loading';
import { Badge } from '../../components/ui/badge';
import { API_URL } from '../../config';
import { query } from '../../lib/api';
import { cn } from '../../lib/utils';
import { fetchMcpServers, fetchWebhooks, isForbidden, settingsKeys } from './keys';
import { McpServersSection } from './McpServersSection';

function stepErrorMessage(error: unknown, fallback: string): string {
  if (isForbidden(error)) return 'Solo el dueño o un admin puede ver este paso.';
  return fallback;
}

type StepState = { isPending: boolean; error: unknown };

type StepProps = {
  done: boolean;
  number?: number;
  title: string;
  badge?: string;
  optional?: boolean;
  state?: StepState;
  errorFallback?: string;
  contentClassName?: string;
  children: ReactNode;
};

function stepMarker(done: boolean, number?: number, optional = false) {
  if (done) return <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-green" />;
  if (optional) return <span aria-hidden="true" className="mt-0.5 size-4 shrink-0" />;
  return (
    <span aria-hidden="true" className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-md border border-hairline font-mono text-[11px] leading-none text-muted-foreground">
      {number}
    </span>
  );
}

function Step({
  done,
  number,
  title,
  badge,
  optional = false,
  state,
  errorFallback,
  contentClassName = 'min-w-0 flex-1 space-y-1',
  children,
}: StepProps) {
  return (
    <li className={cn('flex items-start gap-3', optional && 'border-t border-hairline pt-5')}>
      {stepMarker(done, number, optional)}
      <span className="sr-only">{done ? 'Completado' : 'Pendiente'}</span>
      <div className={contentClassName}>
        {badge ? (
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{title}</h3>
            <Badge variant="outline">{badge}</Badge>
          </div>
        ) : (
          <h3 className="text-sm font-semibold">{title}</h3>
        )}
        {state?.isPending ? (
          <Skeleton label="Cargando…" className="h-4 w-24" />
        ) : state?.error ? (
          <p role="alert" className="text-sm text-destructive">
            {stepErrorMessage(state.error, errorFallback ?? '')}
          </p>
        ) : (
          children
        )}
      </div>
    </li>
  );
}

export function ConnectTab() {
  const keys = useQuery({
    queryKey: settingsKeys.agentKeys,
    queryFn: () => query('apikey.list', {}),
  });
  const webhooks = useQuery({
    queryKey: settingsKeys.webhooks,
    queryFn: fetchWebhooks,
  });
  const servers = useQuery({
    queryKey: settingsKeys.mcpServers,
    queryFn: fetchMcpServers,
  });
  const properties = useQuery({
    queryKey: settingsKeys.propertiesAny,
    queryFn: () => query('property.list', { limit: 1 }),
  });

  const connectionQueries = [keys, webhooks, servers];
  if (connectionQueries.every((item) => isForbidden(item.error))) {
    return (
      <section aria-labelledby="conectar-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="conectar-title" className="text-base font-semibold">Conectar tu host</h2>
          <p className="text-sm text-muted-foreground">
            Tres pasos para conectar tu sistema, y uno opcional.
          </p>
        </div>
        <p role="alert" className="text-sm text-destructive">
          Solo el dueño o un admin puede conectar un host.
        </p>
      </section>
    );
  }

  // Panel session keys expire; host keys from apikey.exchange/issue never do.
  const keysDone = keys.data?.items.some(
    (item) => item.kind === 'permanent' && item.revoked_at === null && item.expires_at === null,
  ) ?? false;
  const webhooksDone = webhooks.data?.items.some((item) => item.status === 'active') ?? false;
  const serversDone = servers.data?.servers.some((item) => item.status === 'active') ?? false;
  const propertiesDone = (properties.data?.items.length ?? 0) > 0;

  return (
    <section aria-labelledby="conectar-title" className="border-t border-foreground pt-4 space-y-4">
      <div>
        <h2 id="conectar-title" className="text-base font-semibold">Conectar tu host</h2>
        <p className="text-sm text-muted-foreground">
          Tres pasos para conectar tu sistema, y uno opcional.
        </p>
      </div>

      <ol aria-label="Pasos para conectar tu host" className="space-y-5">
        <Step
          done={keysDone}
          number={1}
          title="Clave de API"
          state={keys}
          errorFallback="No pudimos cargar las claves de API."
        >
          <p className="text-sm text-muted-foreground">
            El host y su agente usan esta clave para la API y el MCP.
          </p>
          {!keysDone && (
            <Link
              to="/ajustes/agente"
              className="text-sm text-primary underline underline-offset-4"
            >
              Ir a Agente
            </Link>
          )}
        </Step>

        <Step
          done={webhooksDone}
          number={2}
          title="Webhooks"
          state={webhooks}
          errorFallback="No pudimos cargar tus webhooks."
        >
          <p className="text-sm text-muted-foreground">
            Recibe eventos firmados de tu cuenta en tu sistema.
          </p>
          {!webhooksDone && (
            <Link
              to="/ajustes/webhooks"
              className="text-sm text-primary underline underline-offset-4"
            >
              Ir a Webhooks
            </Link>
          )}
        </Step>

        <Step
          done={propertiesDone}
          number={3}
          title="Inventario"
          state={properties}
          errorFallback="No pudimos cargar tu inventario."
        >
          <p className="text-sm text-muted-foreground">
            Carga tus propiedades por CSV o por la API.
          </p>
          {!propertiesDone && (
            <div className="flex flex-wrap gap-3">
              <Link
                to="/importaciones"
                className="text-sm text-primary underline underline-offset-4"
              >
                Importar CSV
              </Link>
              <a
                href={`${API_URL}/openapi.json`}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-primary underline underline-offset-4"
              >
                Ver API (OpenAPI)
              </a>
            </div>
          )}
        </Step>

        <Step
          done={serversDone}
          title="Servidores MCP del host"
          badge="Opcional"
          optional
          contentClassName="min-w-0 flex-1 space-y-2"
        >
          <p className="text-sm text-muted-foreground">
            Conecta las herramientas de tu sistema para que el asistente las use.
          </p>
          <McpServersSection />
        </Step>
      </ol>
    </section>
  );
}
