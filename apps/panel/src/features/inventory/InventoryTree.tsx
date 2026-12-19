import type { PropertyKind } from '@temari/contracts';
import { CANONICAL_PROPERTY_KINDS } from '@temari/contracts';
import { Plus } from 'lucide-react';
import { Link } from 'react-router';
import { Skeleton } from '../../components/loading';
import { PageHeader } from '../../components/page-header';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { friendlyError } from '../settings/keys';
import type { InventoryFilters, InventoryNode } from './useInventory';
import { useInventory } from './useInventory';
import { useVocabulary } from './useVocabulary';

// Filtro de activación en duro: el vocabulario solo cubre llaves de propiedad,
// no el ciclo de vida del CRM.
const activeFilters = [
  { value: 'all', label: 'Todos los estados' },
  { value: 'true', label: 'Activas' },
  { value: 'false', label: 'Inactivas' },
] as const;

const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const estadoLabel = 'font-mono text-[11px] uppercase tracking-[0.06em]';

function formatPrice(amount: number, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    // El contrato solo exige 3 caracteres: una moneda no ISO no debe romper el árbol.
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(amount);
  }
}

function InventoryRow({ node, depth, locale, label }: {
  node: InventoryNode;
  depth: number;
  locale: string;
  label: (key: string) => string;
}) {
  const rollup = node.rollup;
  const offer = rollup?.from_prices[0];
  const address = node.location.address?.trim();
  return (
    <li>
      <Link
        to={`/inventario/${node.id}`}
        className="grid grid-cols-[minmax(0,1fr)_11rem_6rem_minmax(0,20rem)] items-center gap-x-3 border-b border-hairline py-2 pr-2 transition-colors duration-[120ms] ease-out hover:bg-accent"
      >
        <span className="min-w-0" style={{ paddingLeft: `${depth * 20 + 8}px` }}>
          <span className="block truncate font-medium">
            {node.name}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {address}
          </span>
        </span>
        <span className="min-w-0 text-xs text-muted-foreground">
          {cap(label(`kind.${node.kind}`))}
          {node.subtype ? ` · ${cap(label(`subtype.${node.kind}.${node.subtype}`))}` : ''}
        </span>
        <span className="justify-self-end">
          <Badge variant="outline" className={estadoLabel}>
            {node.active ? 'Activa' : 'Inactiva'}
          </Badge>
        </span>
        <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-right text-xs text-muted-foreground">
          {rollup && (
            <span className="whitespace-nowrap">
              {rollup.units_available} de {rollup.units_total} disponibles
            </span>
          )}
          {offer ? (
            <span className="flex shrink-0 items-center gap-2">
              <span>{label(`operation.${offer.type}`)}</span>
              <span data-numeric className="font-mono text-xs tabular-nums text-foreground">
                {`desde ${formatPrice(offer.price, offer.currency, locale)}`}
              </span>
            </span>
          ) : (
            <span className="shrink-0">—</span>
          )}
        </span>
      </Link>
      {node.children.length > 0 && (
        <ul className="list-none">
          {node.children.map((child) => (
            <InventoryRow key={child.id} node={child} depth={depth + 1} locale={locale} label={label} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function InventoryTree({
  filters,
  onPatch,
}: {
  filters: InventoryFilters;
  onPatch: (patch: Partial<InventoryFilters>) => void;
}) {
  const { groups, projects, isPending, isError, error, refetch } = useInventory(filters);
  const { locale, label, isPending: vocabularyPending } = useVocabulary();

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <PageHeader
        title="Propiedades"
        actions={
          <Button asChild>
            <Link to="/inventario/nueva">
              <Plus aria-hidden />
              Nueva propiedad
            </Link>
          </Button>
        }
      >
        <div className="flex flex-wrap gap-2" aria-label="Filtros de inventario">
          <Select
            value={filters.kind ?? 'all'}
            onValueChange={(value) => onPatch({ kind: value === 'all' ? undefined : value as PropertyKind })}
          >
            <SelectTrigger aria-label="Tipo" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos los tipos</SelectItem>
              {CANONICAL_PROPERTY_KINDS.map((kind) => (
                <SelectItem key={kind} value={kind}>{label(`kind.${kind}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={filters.active === undefined ? 'all' : String(filters.active)}
            onValueChange={(value) => onPatch({ active: value === 'all' ? undefined : value === 'true' })}
          >
            <SelectTrigger aria-label="Estado" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {activeFilters.map((filter) => (
                <SelectItem key={filter.value} value={filter.value}>{filter.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={filters.project_id ?? 'all'}
            onValueChange={(value) => onPatch({ project_id: value === 'all' ? undefined : value })}
          >
            <SelectTrigger aria-label="Proyecto" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos los proyectos</SelectItem>
              <SelectItem value="none">Sin proyecto</SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </PageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {(isPending || (vocabularyPending && !isError)) && (
          <Skeleton label="Cargando inventario…" className="space-y-3 p-4">
            {Array.from({ length: 6 }, (_, i) => (
              <div
                key={i}
                className="grid grid-cols-[minmax(0,1fr)_11rem_6rem_minmax(0,20rem)] items-center gap-x-3 border-b border-hairline py-2"
              >
                <div className="space-y-1">
                  <div className="h-4 w-56 bg-foreground/10" />
                  <div className="h-3 w-40 bg-foreground/10" />
                </div>
                <div className="h-3 w-24 bg-foreground/10" />
                <div className="h-3 w-16 bg-foreground/10" />
                <div className="h-3 w-32 justify-self-end bg-foreground/10" />
              </div>
            ))}
          </Skeleton>
        )}
        {isError && (
          <div className="space-y-2 p-4 text-center">
            <p className="text-sm text-muted-foreground">{friendlyError(error, 'No pudimos cargar el inventario.')}</p>
            <Button variant="outline" onClick={refetch}>Reintentar</Button>
          </div>
        )}
        {!isPending && !isError && groups.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">
            Sin propiedades con estos filtros. Crea la primera con «Nueva propiedad».
          </p>
        )}
        {!isPending && !isError && groups.length > 0 && (
          <div
            aria-hidden="true"
            className="grid grid-cols-[minmax(0,1fr)_11rem_6rem_minmax(0,20rem)] gap-x-3 px-2 pb-1 font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted-foreground"
          >
            <span className="pl-2">Nombre</span>
            <span>Tipo</span>
            <span className="justify-self-end">Estado</span>
            <span className="justify-self-end">Precio</span>
          </div>
        )}
        {!isPending && !isError && groups.map((group) => (
          <section key={group.project?.id ?? 'none'} className="mb-4">
            <h2 className="px-2 pb-1 pt-2 font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted-foreground">
              {group.project?.name ?? 'Sin proyecto'}
            </h2>
            <ul>
              {group.roots.map((root) => (
                <InventoryRow key={root.id} node={root} depth={0} locale={locale ?? 'es-MX'} label={label} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
