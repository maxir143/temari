import { useMutation } from '@tanstack/react-query';
import { Button } from '../../components/ui/button';
import { connectStart, type ConnectKind } from '../../lib/api';
import { ConnectionCard } from './ConnectionCard';
import { connectErrorMessage } from './errors';
import type { ConnectionItem } from './labels';

export function OAuthSourceCard({
  kind,
  title,
  description,
  items,
  busy,
  onDisconnect,
}: {
  kind: ConnectKind;
  title: string;
  description: string;
  items: ConnectionItem[];
  busy: boolean;
  onDisconnect: () => void;
}) {
  const mutation = useMutation({
    mutationFn: () => connectStart(kind),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const error = mutation.error ? connectErrorMessage(mutation.error) : null;

  return (
    <ConnectionCard
      title={title}
      description={description}
      items={items}
      busy={busy}
      onDisconnect={onDisconnect}
    >
      <Button
        size="sm"
        disabled={mutation.isPending}
        aria-label={mutation.isPending ? `Conectando ${title}…` : `Conectar ${title}`}
        aria-describedby={error ? `connect-error-${kind}` : undefined}
        onClick={() => mutation.mutate()}
      >
        {mutation.isPending ? 'Conectando…' : 'Conectar'}
      </Button>
      {error && (
        <p id={`connect-error-${kind}`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </ConnectionCard>
  );
}
