import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { apikeyList } from '@temari/contracts';
import { useState } from 'react';
import type { z } from 'zod';
import { Link } from 'react-router';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Skeleton } from '../../components/loading';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { API_URL } from '../../config';
import { command, query } from '../../lib/api';
import { formatDate } from '../../lib/dates';
import { CopyButton } from './CopyButton';
import { isForbidden, settingsKeys } from './keys';

type AgentKey = z.output<typeof apikeyList.output>['items'][number];

/** The command the user pastes into their own agent, pointing at our MCP endpoint. */
function connectCommand(apiKey: string): string {
  return `claude mcp add temari --transport http ${API_URL}/v1/mcp --header "Authorization: Bearer ${apiKey}"`;
}

function keyState(key: AgentKey): { label: string; variant: 'default' | 'secondary' | 'destructive' } {
  if (key.revoked_at) return { label: 'Revocada', variant: 'destructive' };
  if (key.expires_at && new Date(key.expires_at).getTime() < Date.now()) {
    return { label: 'Caducada', variant: 'secondary' };
  }
  return { label: 'Activa', variant: 'default' };
}

function isPanelSession(key: AgentKey): boolean {
  return key.kind === 'permanent' && key.expires_at !== null;
}

function isActiveSession(key: AgentKey): boolean {
  return isPanelSession(key) && !key.revoked_at
    && !(key.expires_at && new Date(key.expires_at).getTime() < Date.now());
}

function keyLabel(key: AgentKey): { title: string; hint: string } {
  if (key.kind === 'setup') {
    return { title: 'Temporal (configuración)', hint: '24 h, para configuración inicial' };
  }
  if (isPanelSession(key)) {
    return {
      title: 'Sesión del panel',
      hint: 'Se crea al iniciar sesión en el panel y caduca sola.',
    };
  }
  return { title: key.name || 'Clave permanente', hint: 'Para uso continuo de tu agente' };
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
    <Card className="gap-3 border border-hairline bg-card">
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
            <code className="min-w-0 flex-1 break-all border border-hairline bg-card px-1 font-mono text-xs">{apiKey}</code>
            <CopyButton value={apiKey} label="clave" />
          </div>
        </div>
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Conecta tu agente</p>
          <pre className="overflow-x-auto border border-hairline bg-card p-2 font-mono text-xs">{line}</pre>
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
  const [issued, setIssued] = useState<{ api_key: string; expires_at: string } | null>(null);
  const [exchanged, setExchanged] = useState<string | null>(null);
  const [target, setTarget] = useState<AgentKey | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: settingsKeys.agentKeys });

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

  if (keys.isPending) return <Skeleton label="Cargando claves de agente…" className="h-48" />;

  const allItems = (keys.data?.items ?? []).slice().sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  const items = allItems.filter((key) => !isPanelSession(key));
  const panelSessions = allItems.filter(isPanelSession);
  const activeSessions = panelSessions.filter(isActiveSession);
  const error = issue.error ?? exchange.error;

  const renderKey = (key: AgentKey) => {
    const state = keyState(key);
    const kind = keyLabel(key);
    return (
      <li key={key.api_key_id} className="p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">{kind.title}</h3>
              <Badge variant={state.variant} className={state.variant === 'default' ? 'text-green' : undefined}>
                {state.label}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{kind.hint}</p>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
              <div className="flex gap-1">
                <dt>Prefijo</dt>
                <dd className="font-mono text-foreground">{key.prefix}…</dd>
              </div>
              <div className="flex gap-1">
                <dt>Creada</dt>
                <dd className="text-foreground">{key.created_at ? formatDate(key.created_at) : '—'}</dd>
              </div>
              <div className="flex gap-1">
                <dt>Caduca:</dt>
                <dd className="text-foreground">{key.expires_at ? formatDate(key.expires_at) : 'nunca'}</dd>
              </div>
              <div className="flex gap-1">
                <dt>Nombre</dt>
                <dd className="text-foreground">{key.name}</dd>
              </div>
            </dl>
          </div>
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
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby="agente-claves-title" className="border-t border-foreground pt-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="agente-claves-title" className="text-base font-semibold">Claves de agente</h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              Tu agente se conecta a Temari por MCP con una clave de agente. La clave nueva es
              temporal (24 h): conéctalo y luego canjéala aquí por una permanente.
            </p>
          </div>
          <Button size="sm" disabled={issue.isPending} onClick={() => issue.mutate()}>
            {issue.isPending ? 'Generando…' : 'Nueva clave de agente'}
          </Button>
        </div>

        {error && (
        <p role="alert" className="text-sm text-destructive">
          No pudimos completar la operación. Inténtalo de nuevo.
        </p>
      )}
      {keys.isError && (
        <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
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

      <p className="text-sm text-muted-foreground">
        ¿Primera vez?{' '}
        <Link to="/ajustes/conectar" className="text-primary underline underline-offset-4">
          Ver pasos en Conectar
        </Link>
      </p>

      {items.length === 0 && !keys.isError && (
        <Card className="gap-2 py-10 text-center">
          <CardDescription>
            Crea una nueva clave temporal, conecta tu agente por MCP y canjéala aquí por una clave
            permanente. Mientras tanto tu agente solo puede completar la configuración inicial.
          </CardDescription>
        </Card>
      )}

      {items.length > 0 && (
        <ul className="divide-y divide-hairline border border-hairline" aria-label="Claves de agente">
          {items.map(renderKey)}
        </ul>
      )}

      {panelSessions.length > 0 && (
        <details className="border-t border-hairline pt-4">
          <summary className="cursor-pointer text-sm font-semibold">
            Sesiones del panel ({activeSessions.length} {activeSessions.length === 1 ? 'activa' : 'activas'})
          </summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Cada inicio de sesión en el panel crea una. Caducan solas.
          </p>
          <ul className="mt-3 divide-y divide-hairline border border-hairline" aria-label="Sesiones del panel">
            {activeSessions.map(renderKey)}
          </ul>
        </details>
      )}
      </section>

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
