import { Inbox } from 'lucide-react';
import { Link, useMatch } from 'react-router';
import { PageHeader } from '../../components/page-header';
import { Skeleton } from '../../components/loading';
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
      <PageHeader title="Conversaciones" actions={<NewLeadDialog />}>
        <LeadFilters filters={filters} onPatch={onPatch} />
      </PageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {isPending && (
          <Skeleton label="Cargando leads…">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="space-y-2 border-b border-hairline px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="h-4 w-2/5 bg-foreground/10" />
                  <div className="h-3 w-10 bg-foreground/10" />
                </div>
                <div className="h-4 w-4/5 bg-foreground/10" />
                <div className="flex gap-1">
                  <div className="h-5 w-20 bg-foreground/10" />
                  <div className="h-5 w-28 bg-foreground/10" />
                </div>
              </div>
            ))}
          </Skeleton>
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
