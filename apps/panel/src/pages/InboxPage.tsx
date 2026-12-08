import { useCallback, useState } from 'react';
import { Outlet, useMatch } from 'react-router';
import { LeadList } from '../features/inbox/LeadList';
import type { ListFilters } from '../features/inbox/types';
import { cn } from '../lib/utils';

export function InboxPage() {
  const [filters, setFilters] = useState<ListFilters>({});
  const onPatch = useCallback((patch: Partial<ListFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  }, []);
  const detailOpen = useMatch('/conversaciones/:leadId') !== null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 md:flex-row md:gap-0">
      <section
        aria-label="Lista de leads"
        className={cn(
          'min-h-0 flex-1 md:w-[380px] md:flex-none md:border-r md:border-border',
          detailOpen && 'hidden md:block',
        )}
      >
        <LeadList filters={filters} onPatch={onPatch} />
      </section>
      <section
        aria-label="Detalle del lead"
        className={cn('min-h-0 flex-1', !detailOpen && 'hidden md:block')}
      >
        {detailOpen ? (
          <Outlet />
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center font-display text-lg italic text-muted-foreground">
            Selecciona un lead para ver la conversación.
          </div>
        )}
      </section>
    </div>
  );
}
