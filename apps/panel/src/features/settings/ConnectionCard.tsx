import { useState, type ReactNode } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../../components/ui/card';
import { cn } from '../../lib/utils';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { connectionStatus, type ConnectionItem } from './labels';

export function ConnectionCard({
  title,
  description,
  items,
  busy = false,
  onDisconnect,
  children,
}: {
  title: string;
  description: string;
  items: ConnectionItem[];
  busy?: boolean;
  onDisconnect?: () => void;
  children?: ReactNode;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const status = connectionStatus(items);
  const active = items.filter((item) => item.status === 'active');

  return (
    <Card className="gap-4">
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <CardTitle className="text-base">{title}</CardTitle>
          <Badge variant={status.variant} className={cn(status.label === 'Conectado' && 'bg-emerald-600')}>
            {status.label}
          </Badge>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {items.length > 0 ? (
          <ul className="space-y-1">
            {items.map((item) => (
              <li key={item.id} className="flex min-w-0 gap-2">
                <span className="min-w-0 truncate font-medium" title={item.label}>{item.label}</span>
                {item.external_ref_display && (
                  <span className="min-w-0 truncate text-muted-foreground" title={item.external_ref_display}>
                    · {item.external_ref_display}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">Aún no hay conexiones de este tipo.</p>
        )}
        {children}
      </CardContent>
      {onDisconnect && active.length > 0 && (
        <CardFooter className="justify-end border-t pt-4">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setConfirmOpen(true)}
          >
            Desconectar
          </Button>
        </CardFooter>
      )}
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
    </Card>
  );
}
