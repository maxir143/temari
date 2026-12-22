import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Skeleton } from '../../components/loading';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { API_URL } from '../../config';
import { query } from '../../lib/api';
import { cn } from '../../lib/utils';
import { friendlyError, isForbidden, settingsKeys } from './keys';

function stepErrorMessage(error: unknown, fallback: string): string {
  if (isForbidden(error)) return 'No tienes permiso para ver este paso.';
  return fallback;
}

type StepState = { isPending: boolean; error: unknown };

type StepProps = {
  done: boolean;
  number?: number;
  title: string;
  badge?: string;
  next?: boolean;
  state?: StepState;
  errorFallback?: string;
  contentClassName?: string;
  children: ReactNode;
};

function stepMarker(done: boolean, number?: number) {
  if (done) return <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-green" />;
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
  next = false,
  state,
  errorFallback,
  contentClassName = 'min-w-0 flex-1 space-y-1',
  children,
}: StepProps) {
  return (
    <li
      className={cn(
        'flex items-start gap-3',
        next && 'border-l-2 border-foreground bg-card py-3 pl-3 pr-3',
      )}
    >
      {stepMarker(done, number)}
      <span className="sr-only">{done ? 'Completado' : next ? 'Siguiente paso' : 'Pendiente'}</span>
      <div className={contentClassName}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          {next && <Badge variant="default">Siguiente</Badge>}
          {badge && <Badge variant="outline">{badge}</Badge>}
        </div>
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

export function SetupTab() {
  const setup = useQuery({
    queryKey: settingsKeys.setupStatus,
    queryFn: () => query('setup.status', {}),
    refetchOnMount: 'always',
  });
  const versions = useQuery({
    queryKey: settingsKeys.assistantConfigs,
    queryFn: () => query('assistant_config.list', {}),
    refetchOnMount: 'always',
  });

  if (setup.isPending || versions.isPending) {
    return <Skeleton label="Cargando tu inicio…" className="h-80" />;
  }

  const setupForbidden = isForbidden(setup.error);
  const versionsForbidden = isForbidden(versions.error);

  if (setupForbidden) {
    return (
      <section aria-labelledby="inicio-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="inicio-title" className="text-base font-semibold">Pon en marcha tu asistente</h2>
        </div>
        <p role="alert" className="text-sm text-destructive">
          No tienes permiso para ver esta página.
        </p>
      </section>
    );
  }

  if (setup.isError || (versions.isError && !versionsForbidden)) {
    const error = setup.error ?? versions.error;
    return (
      <section aria-labelledby="inicio-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="inicio-title" className="text-base font-semibold">Pon en marcha tu asistente</h2>
        </div>
        <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
          <p>{friendlyError(error, 'No pudimos cargar los pasos de inicio.')}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void setup.refetch();
              void versions.refetch();
            }}
          >
            Reintentar
          </Button>
        </div>
      </section>
    );
  }

  const done = new Map((setup.data?.steps ?? []).map((step) => [step.key, step.done]));
  const nextStep = setup.data?.next_step ?? null;
  const defaultProfileActive = versions.data?.items.some(
    (item) => item.playbook === 'default' && item.is_active,
  ) ?? false;

  return (
    <div className="space-y-8">
      <section aria-labelledby="inicio-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="inicio-title" className="text-base font-semibold">Pon en marcha tu asistente</h2>
        </div>

        <ol aria-label="Pasos para poner en marcha tu asistente" className="space-y-5">
          <Step
            done={done.get('model_configured') ?? false}
            number={1}
            title="Conecta un modelo de IA"
            next={nextStep === 'model_configured'}
          >
            <p className="text-sm text-muted-foreground">
              Guarda tu clave y elige el modelo del chat.
            </p>
            <Link
              to="/ajustes/claves"
              className="text-sm text-primary underline underline-offset-4"
            >
              Ir a Claves y modelos
            </Link>
          </Step>

          <Step
            done={defaultProfileActive}
            number={2}
            title="Elige un perfil"
            badge={defaultProfileActive ? undefined : 'Opcional'}
            state={versionsForbidden ? versions : undefined}
            errorFallback="No pudimos cargar tu perfil."
          >
            <p className="text-sm text-muted-foreground">
              Decide qué hace el asistente con cada lead.
            </p>
            <Link
              to="/ajustes/asistente"
              className="text-sm text-primary underline underline-offset-4"
            >
              Ir a Asistente
            </Link>
          </Step>

          <Step
            done={done.get('availability_set') ?? false}
            number={3}
            title="Define tu horario de visitas"
            next={nextStep === 'availability_set'}
          >
            <p className="text-sm text-muted-foreground">
              El asistente solo ofrece visitas dentro de este horario. Activa al menos un día.
            </p>
            <Link
              to="/ajustes/disponibilidad"
              className="text-sm text-primary underline underline-offset-4"
            >
              Ir a Disponibilidad
            </Link>
          </Step>

          <Step
            done={done.get('webhook_created') ?? false}
            number={4}
            title="Avisa a tu sistema"
            next={nextStep === 'webhook_created'}
          >
            <p className="text-sm text-muted-foreground">
              Recibe cada evento de tu cuenta en un webhook.
            </p>
            <Link
              to="/ajustes/webhooks"
              className="text-sm text-primary underline underline-offset-4"
            >
              Ir a Webhooks
            </Link>
          </Step>

          <Step
            done={done.get('first_lead') ?? false}
            number={5}
            title="Carga tu primer lead"
            next={nextStep === 'first_lead'}
          >
            <p className="text-sm text-muted-foreground">
              Créalo a mano o importa un CSV.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link
                to="/conversaciones"
                className="text-sm text-primary underline underline-offset-4"
              >
                Ir a Conversaciones
              </Link>
              <Link
                to="/importaciones"
                className="text-sm text-primary underline underline-offset-4"
              >
                Importar CSV
              </Link>
            </div>
          </Step>
        </ol>

        {nextStep === null && (
          <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-4">
            <p role="status" className="text-sm font-medium">Todo listo.</p>
            <Button asChild size="sm">
              <Link to="/chat">Probar el chat</Link>
            </Button>
          </div>
        )}
      </section>

      <section aria-labelledby="control-total-title" className="border-t border-foreground pt-4 space-y-3">
        <div>
          <h2 id="control-total-title" className="text-base font-semibold">Control total</h2>
          <p className="text-sm text-muted-foreground">
            Todo lo que ves aquí, y mucho más, se ajusta por API o MCP.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link
            to="/ajustes/agente"
            className="text-sm text-primary underline underline-offset-4"
          >
            Crear una clave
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
      </section>
    </div>
  );
}
