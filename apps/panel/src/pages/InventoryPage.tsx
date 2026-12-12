import { useCallback, useState } from 'react';
import { InventoryTree } from '../features/inventory/InventoryTree';
import type { InventoryFilters } from '../features/inventory/useInventory';

export function InventoryPage() {
  const [filters, setFilters] = useState<InventoryFilters>({});
  const onPatch = useCallback((patch: Partial<InventoryFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  }, []);
  return <InventoryTree filters={filters} onPatch={onPatch} />;
}
