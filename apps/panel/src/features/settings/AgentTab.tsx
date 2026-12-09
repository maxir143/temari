import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { apikeyList } from '@temari/contracts';
import { Check, Circle } from 'lucide-react';
import { useState } from 'react';
import type { z } from 'zod';
import { Link } from 'react-router';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { API_URL } from '../../config';
import { command, query } from '../../lib/api';
import { CopyButton } from './CopyButton';
import { isForbidden, settingsKeys } from './keys';

type AgentKey = z.output<typeof apikeyList.output>['items'][number];

/** The command the user pastes into their own agent, pointing at our MCP endpoint. */
function connectCommand(apiKey: string): string {
  return `claude mcp add temari --transport http ${API_URL}/v1/mcp --header "Authorization: Bearer ${apiKey}"`;
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString('es') : '—';
}

function keyState(key: AgentKey): { label: string; variant: 'default' | 'secondary' | 'destructive' } {
  if (key.revoked_at) return { label: 'Revocada', variant: 'destructive' };
  if (key.expires_at && new Date(key.expires_at).getTime() < Date.now()) {
    return { label: 'Caducada', variant: 'secondary' };
  }
  return { label: 'Activa', variant: 'default' };
}

function kindLabel(kind: AgentKey['kind']): { title: string; hint: string } {
  return kind === 'setup'
    ? { title: 'Temporal (configuración)', hint: 'Temporal: 24 h, para configuración inicial' }
    : { title: 'Permanente', hint: 'Permanente: para uso continuo de tu agente' };
}

/** One-time key reveal: the secret plus the copy-paste connect command. */
function KeyReveal({
  apiKey,
  title,
  description,
  onDone,
}: {
  apiKey: string;
  title: string;
  description: string;
  onDone: () => void;
}) {
  const line = connectCommand(apiKey);
  return (
    <Card className="gap-3 border border-border bg-card">
      <CardHeader>
        <CardTitle className="text-sm font-semibold">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          Cópiala ahora: no se mostrará de nuevo.
        </p>
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Clave</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all border border-border bg-card px-1 font-mono text-xs">{apiKey}</code>
            <CopyButton value={apiKey} label="clave" />
          </div>
        </div>
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Conecta tu agente</p>
          <pre className="overflow-x-auto border border-border bg-card p-2 font-mono text-xs">{line}</pre>
          <CopyButton value={line} label="comando" />
        </div>
        <Button variant="outline" size="sm" onClick={onDone}>Listo</Button>
      </CardContent>
    </Card>
  );
}

export function AgentTab() {
  const queryClient = useQueryClient();
  const keys = useQuery({
    queryKey: settingsKeys.agentKeys,
    queryFn: () => query('apikey.list', {}),
  });
  const status = useQuery({
    queryKey: settingsKeys.setupStatus,
    queryFn: () => query('setup.status', {}),
  });
  const [issued, setIssued] = useState<{ api_key: string; expires_at: string } | null>(null);
  const [exchanged, setExchanged] = useState<string | null>(null);
  const [target, setTarget] = useState<AgentKey | null>(null);

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: settingsKeys.agentKeys }),
    queryClient.invalidateQueries({ queryKey: settingsKeys.setupStatus }),
  ]);

  const issue = useMutation({
    mutationFn: () => command('apikey.setup_issue', {}),
    onSuccess: (result) => {
      setIssued({ api_key: result.api_key, expires_at: result.expires_at });
      setExchanged(null);
      return refresh();
    },
  });
  const exchange = useMutation({
    mutationFn: (setup_key_id: string) => command('apikey.exchange', { setup_key_id }),
    onSuccess: (result) => {
      setIssued(null);
      setExchanged(result.api_key);
      setTarget(null);
      return refresh();
    },
  });

  if (keys.isPending) return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;

  const items = (keys.data?.items ?? []).slice().sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  const error = issue.error ?? exchange.error;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          Tu agente se conecta a Temari por MCP con una clave de agente. Genera una temporal,
          conéctalo y luego canjéala aquí por una permanente.
        </p>
        <Button size="sm" disabled={issue.isPending} onClick={() => issue.mutate()}>
          {issue.isPending ? 'Generando…' : 'Generar clave de agente (temporal)'}
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          No pudimos completar la operación. Inténtalo de nuevo.
        </p>
      )}
      {keys.isError && (
        <div role="alert" className="space-y-3 border border-border p-6 text-sm">
          <p>
            {isForbidden(keys.error)
              ? 'Solo el dueño o un admin puede gestionar claves de agente.'
              : 'No pudimos cargar tus claves de agente.'}
          </p>
          <Button variant="outline" size="sm" onClick={() => void keys.refetch()}>Reintentar</Button>
        </div>
      )}

      {issued && (
        <KeyReveal
          apiKey={issued.api_key}
          title="Tu clave temporal está lista"
          description={`Temporal: 24 h, para configuración inicial. Caduca el ${formatDate(issued.expires_at)}.`}
          onDone={() => setIssued(null)}
        />
      )}

      {exchanged && (
        <KeyReveal
          apiKey={exchanged}
          title="Tu clave permanente está lista"
          description="Permanente: para uso continuo de tu agente."
          onDone={() => setExchanged(null)}
        />
      )}

      {status.data && status.data.steps.length > 0 && (
        <section aria-labelledby="pasos-title" className="border-t border-border pt-4">
          <h2 id="pasos-title" className="text-base font-semibold">Pasos de configuración</h2>
          <ul className="mt-3 space-y-2">
            {status.data.steps.map((step) => (
              <li key={step.key} className="flex items-start gap-2 text-sm">
                {step.done
                  ? <Check aria-label="Completado" className="mt-0.5 size-4 shrink-0 text-green" />
                  : <Circle aria-label="Pendiente" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 flex-1">
                  <span className={step.done ? 'text-muted-foreground line-through' : undefined}>
                    {step.hint}
                  </span>
                  {!step.done && step.human_action && (
                    <>
                      {' '}
                      <Link to={step.human_action} className="text-primary underline underline-offset-4">
                        Ir al panel
                      </Link>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {items.length === 0 && !keys.isError && (
        <Card className="gap-2 py-10 text-center">
          <CardDescription>
            Genera una clave temporal, conecta tu agente por MCP y canjéala aquí por una clave
            permanente. Mientras tanto tu agente solo puede completar la configuración inicial.
          </CardDescription>
        </Card>
      )}

      {items.length > 0 && (
        <ul className="space-y-3" aria-label="Claves de agente">
          {items.map((key) => {
            const state = keyState(key);
            const kind = kindLabel(key.kind);
            return (
              <li key={key.api_key_id}>
                <Card className="gap-3">
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <CardTitle className="text-sm font-semibold">{kind.title}</CardTitle>
                        <CardDescription>{kind.hint}</CardDescription>
                      </div>
                      <Badge variant={state.variant} className={state.variant === 'default' ? 'text-green' : undefined}>
                        {state.label}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="flex flex-wrap items-end justify-between gap-3">
                    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
                      <div className="flex gap-1">
                        <dt>Prefijo</dt>
                        <dd className="font-mono text-foreground">{key.prefix}…</dd>
                      </div>
                      <div className="flex gap-1">
                        <dt>Creada</dt>
                        <dd className="text-foreground">{formatDate(key.created_at)}</dd>
                      </div>
                      <div className="flex gap-1">
                        <dt>Caduca</dt>
                        <dd className="text-foreground">{formatDate(key.expires_at)}</dd>
                      </div>
                      <div className="flex gap-1">
                        <dt>Nombre</dt>
                        <dd className="text-foreground">{key.name}</dd>
                      </div>
                    </dl>
                    {key.kind === 'setup' && !key.revoked_at && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={exchange.isPending}
                        onClick={() => setTarget(key)}
                      >
                        Canjear
                      </Button>
                    )}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        title="Canjear clave temporal"
        description={`Se revoca la clave ${target?.prefix ?? ''}… y se emite una permanente. La clave temporal deja de funcionar y solo se puede canjear una vez.`}
        confirmLabel="Canjear"
        onConfirm={() => { if (target) exchange.mutate(target.api_key_id); }}
      />
    </div>
  );
}
