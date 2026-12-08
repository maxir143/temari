import { Inbox } from 'lucide-react';
import { Link, useMatch } from 'react-router';
import { Button } from '../../components/ui/button';
import { LeadFilters } from './LeadFilters';
import { LeadRow } from './LeadRow';
import { NewLeadDialog } from './NewLeadDialog';
import { useLeadList } from './useLeadList';
import type { ListFilters } from './types';

export function LeadList({
  filters,
  onPatch,
}: {
  filters: ListFilters;
  onPatch: (patch: Partial<ListFilters>) => void;
}) {
  const { items, isPending, isError, isFetchingMore, hasMore, loadMore, refetch } = useLeadList(filters);
  const match = useMatch('/conversaciones/:leadId');

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="shrink-0 space-y-3 border-b border-border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h1 className="font-display text-2xl font-normal">Conversaciones</h1>
          <NewLeadDialog />
        </div>
        <LeadFilters filters={filters} onPatch={onPatch} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {isPending && (
          <p role="status" className="p-4 text-sm text-muted-foreground">Cargando leads…</p>
        )}
        {isError && (
          <div className="space-y-2 p-4 text-center">
            <p className="text-sm text-muted-foreground">No pudimos cargar los leads.</p>
            <Button variant="outline" onClick={refetch}>Reintentar</Button>
          </div>
        )}
        {!isPending && !isError && items.length === 0 && (
          <div className="flex flex-col items-center gap-2 p-10 text-center">
            <Inbox className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="font-display text-lg italic text-muted-foreground">
              Aún no hay leads. Conecta una fuente en{' '}
              <Link to="/ajustes" className="text-primary underline underline-offset-4">Ajustes</Link>.
            </p>
          </div>
        )}
        {items.length > 0 && (
          <ul aria-label="Leads">
            {items.map((lead) => (
              <LeadRow key={lead.id} lead={lead} active={match?.params.leadId === lead.id} />
            ))}
          </ul>
        )}
        {hasMore && (
          <div className="p-2">
            <Button variant="outline" className="w-full" disabled={isFetchingMore} onClick={loadMore}>
              {isFetchingMore ? 'Cargando…' : 'Cargar más'}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
