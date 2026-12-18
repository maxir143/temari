import { useQuery } from '@tanstack/react-query';
import { Check, Circle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge } from '../../components/ui/badge';
import { API_URL } from '../../config';
import { query } from '../../lib/api';
import { fetchMcpServers, fetchWebhooks, isForbidden, settingsKeys } from './keys';
import { McpServersSection } from './McpServersSection';

function stepErrorMessage(error: unknown, fallback: string): string {
  if (isForbidden(error)) return 'Solo el dueño o un admin puede ver este paso.';
  return fallback;
}

type StepState = { isPending: boolean; error: unknown };

type StepProps = {
  done: boolean;
  title: string;
  badge?: string;
  state?: StepState;
  errorFallback?: string;
  contentClassName?: string;
  children: ReactNode;
};

function stepIcon(done: boolean) {
  return done
    ? <Check aria-label="Completado" className="mt-0.5 size-4 shrink-0 text-green" />
    : <Circle aria-label="Pendiente" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

function Step({
  done,
  title,
  badge,
  state,
  errorFallback,
  contentClassName = 'min-w-0 flex-1 space-y-1',
  children,
}: StepProps) {
  return (
    <li className="flex items-start gap-3">
      {stepIcon(done)}
      <div className={contentClassName}>
        {badge ? (
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">{title}</h2>
            <Badge variant="outline">{badge}</Badge>
          </div>
        ) : (
          <h2 className="text-sm font-semibold">{title}</h2>
        )}
        {state?.isPending ? (
          <p role="status" className="text-xs text-muted-foreground">Cargando…</p>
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
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Conecta tu sistema (host) a Temari en cuatro pasos.
        </p>
        <p role="alert" className="text-sm text-destructive">
          Solo el dueño o un admin puede conectar un host.
        </p>
      </div>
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
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Conecta tu sistema (host) a Temari en cuatro pasos.
      </p>

      <ol aria-label="Pasos para conectar tu host" className="space-y-5">
        <Step
          done={keysDone}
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
          done={serversDone}
          title="Servidores MCP del host"
          badge="Opcional"
          contentClassName="min-w-0 flex-1 space-y-2"
        >
          <p className="text-sm text-muted-foreground">
            Conecta las herramientas de tu sistema para que el asistente las use.
          </p>
          <McpServersSection />
        </Step>

        <Step
          done={propertiesDone}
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
      </ol>
    </div>
  );
}
