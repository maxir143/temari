import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Scope, type apikeyList } from '@temari/contracts';
import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { Link } from 'react-router';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Skeleton } from '../../components/loading';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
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

/** One-time key reveal: the secret plus the copy-paste connect command. */
function KeyReveal({
  apiKey,
  name,
  onDone,
}: {
  apiKey: string;
  name: string;
  onDone: () => void;
}) {
  const line = connectCommand(apiKey);
  return (
    <Card className="gap-3 border border-hairline bg-card">
      <CardHeader>
        <CardTitle className="text-sm font-semibold">Tu clave permanente está lista</CardTitle>
        <CardDescription>
          Permanente{name ? ` (${name})` : ''}: para uso continuo de tu agente.
        </CardDescription>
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
  const [keyName, setKeyName] = useState('');
  const [issued, setIssued] = useState<{ api_key: string; name: string } | null>(null);
  const [target, setTarget] = useState<AgentKey | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: settingsKeys.agentKeys });

  const issue = useMutation({
    // An agent key must never mint keys: omit apikeys:write.
    mutationFn: (name: string) => command('apikey.issue', { name, scopes: Scope.options.filter((s) => s !== 'apikeys:write') }),
    onSuccess: (result, name) => {
      setIssued({ api_key: result.api_key, name });
      setKeyName('');
      return refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (api_key_id: string) => command('apikey.revoke', { api_key_id }),
    onSuccess: () => refresh(),
  });

  function submitIssue(event: FormEvent) {
    event.preventDefault();
    const name = keyName.trim();
    if (!name) return;
    issue.mutate(name);
  }

  if (keys.isPending) return <Skeleton label="Cargando claves de agente…" className="h-48" />;

  const items = (keys.data?.items ?? []).slice().sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  const error = issue.error ?? revoke.error;

  const renderKey = (key: AgentKey) => {
    const state = keyState(key);
    return (
      <li key={key.api_key_id} className="p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">{key.name || 'Clave de agente'}</h3>
              <Badge variant={state.variant} className={state.variant === 'default' ? 'text-green' : undefined}>
                {state.label}
              </Badge>
            </div>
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
                <dt>Caduca</dt>
                <dd className="text-foreground">{key.expires_at ? formatDate(key.expires_at) : 'nunca'}</dd>
              </div>
            </dl>
          </div>
          {!key.revoked_at && (
            <Button
              variant="outline"
              size="sm"
              disabled={revoke.isPending}
              onClick={() => setTarget(key)}
            >
              Revocar
            </Button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby="agente-claves-title" className="border-t border-foreground pt-4 space-y-4">
        <div>
          <h2 id="agente-claves-title" className="text-base font-semibold">Claves de agente</h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            Tu agente se conecta a Temari por MCP con una clave permanente. La clave se muestra una
            sola vez; guárdala al crearla.
          </p>
        </div>

        <form className="flex flex-wrap items-end gap-2" onSubmit={submitIssue}>
          <div className="space-y-2">
            <Label htmlFor="agent-key-name">Nombre de la clave</Label>
            <Input
              id="agent-key-name"
              maxLength={80}
              required
              value={keyName}
              onChange={(event) => setKeyName(event.target.value)}
              placeholder="Mi agente"
            />
          </div>
          <Button type="submit" size="sm" disabled={issue.isPending || !keyName.trim()}>
            {issue.isPending ? 'Creando…' : 'Nueva clave de agente'}
          </Button>
        </form>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            No pudimos completar la operación. Inténtalo de nuevo.
          </p>
        )}
        {keys.isError && (
          <div role="alert" className="space-y-3 border border-hairline p-6 text-sm">
            <p>
              {isForbidden(keys.error)
                ? 'No tienes permiso para gestionar claves de agente.'
                : 'No pudimos cargar tus claves de agente.'}
            </p>
            <Button variant="outline" size="sm" onClick={() => void keys.refetch()}>Reintentar</Button>
          </div>
        )}

        {issued && (
          <KeyReveal
            apiKey={issued.api_key}
            name={issued.name}
            onDone={() => setIssued(null)}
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
              Crea una clave permanente para conectar tu agente por MCP.
            </CardDescription>
          </Card>
        )}

        {items.length > 0 && (
          <ul className="divide-y divide-hairline border border-hairline" aria-label="Claves de agente">
            {items.map(renderKey)}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        title="Revocar clave de agente"
        description={`La clave ${target?.prefix ?? ''}… dejará de funcionar de inmediato.`}
        confirmLabel="Revocar"
        destructive
        onConfirm={() => { if (target) revoke.mutate(target.api_key_id); }}
      />
    </div>
  );
}
