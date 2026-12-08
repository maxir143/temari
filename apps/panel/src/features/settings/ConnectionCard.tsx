import { useState, type ReactNode } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { connectionStatus, connectionSummary, type ConnectionItem } from './labels';

export function ConnectionCard({
  title,
  items,
  busy = false,
  onDisconnect,
  action,
  children,
}: {
  title: string;
  items: ConnectionItem[];
  busy?: boolean;
  onDisconnect?: () => void;
  action: ReactNode;
  children?: ReactNode;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const status = connectionStatus(items);
  const active = items.filter((item) => item.status === 'active');
  const summary = connectionSummary(items);

  return (
    <div className="grid grid-cols-1 items-center gap-x-6 gap-y-2 border border-border bg-card px-4 py-2.5 md:grid-cols-[19rem_minmax(0,1fr)_auto]">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="min-w-0 truncate text-sm font-medium" title={title}>{title}</h3>
        <Badge variant={status.variant} className={cn(status.label === 'Conectado' && 'border-green text-green')}>
          {status.label}
        </Badge>
      </div>
      <div className="order-3 flex gap-2 md:order-none md:col-start-3 md:row-start-1">
        {action}
        {onDisconnect && active.length > 0 && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmOpen(true)}>
            Desconectar
          </Button>
        )}
      </div>
      <p className="order-2 min-w-0 truncate text-sm text-muted-foreground md:order-none md:col-start-2 md:row-start-1" title={summary}>{summary}</p>
      {children && <div className="min-w-0 md:col-span-3">{children}</div>}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Desconectar ${title}`}
        description={active.length > 1
          ? `Se desconectarán ${active.length} conexiones. Podrás volver a conectarlas cuando quieras.`
          : 'La conexión dejará de estar activa. Podrás volver a conectarla cuando quieras.'}
        confirmLabel="Desconectar"
        destructive
        onConfirm={onDisconnect ?? (() => {})}
      />
    </div>
  );
}
