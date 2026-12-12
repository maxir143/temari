import type { PropertyKind, PropertyStatus } from '@temari/contracts';
import { CANONICAL_PROPERTY_KINDS } from '@temari/contracts';
import { Plus } from 'lucide-react';
import { Link } from 'react-router';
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

// Etiquetas de estado en duro, como las de etapa en inbox/labels.ts: el
// vocabulario solo cubre llaves de propiedad, no el ciclo de vida del CRM.
const statusLabels: Record<PropertyStatus, string> = {
  draft: 'Borrador',
  available: 'Disponible',
  reserved: 'Reservada',
  closed: 'Cerrada',
};

const statuses = Object.keys(statusLabels) as PropertyStatus[];

function formatRollupPrice(price: { price: number; currency: string }, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: price.currency }).format(price.price);
  } catch {
    // El contrato solo exige 3 caracteres: una moneda no ISO no debe romper el árbol.
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(price.price);
  }
}

function rollupLine(node: InventoryNode, locale: string): string | null {
  const rollup = node.rollup;
  if (!rollup) return null;
  const prices = rollup.from_prices.map((price) => `desde ${formatRollupPrice(price, locale)}`);
  return `${rollup.units_available} de ${rollup.units_total} disponibles${prices.length ? ` · ${prices.join(' · ')}` : ''}`;
}

function InventoryRow({ node, depth, locale, label }: {
  node: InventoryNode;
  depth: number;
  locale: string;
  label: (key: string) => string;
}) {
  const rollup = rollupLine(node, locale);
  return (
    <li>
      <Link
        to={`/inventario/${node.id}`}
        className="flex flex-wrap items-baseline gap-x-3 rounded px-2 py-1.5 hover:bg-card"
        style={{ paddingLeft: `${depth * 20 + 8}px` }}
      >
        <span className="font-medium">{node.name}</span>
        <span className="text-xs text-muted-foreground">
          {label(`kind.${node.kind}`)}
          {node.subtype ? ` · ${label(`subtype.${node.kind}.${node.subtype}`)}` : ''}
        </span>
        <span className="text-xs text-muted-foreground">{statusLabels[node.status]}</span>
        {rollup && <span className="text-xs text-muted-foreground">{rollup}</span>}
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
      <div className="shrink-0 space-y-3 border-b border-border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h1 className="font-display text-2xl font-normal">Propiedades</h1>
          <Button asChild>
            <Link to="/inventario/nueva">
              <Plus aria-hidden />
              Nueva propiedad
            </Link>
          </Button>
        </div>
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
            value={filters.status ?? 'all'}
            onValueChange={(value) => onPatch({ status: value === 'all' ? undefined : value as PropertyStatus })}
          >
            <SelectTrigger aria-label="Estado" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos los estados</SelectItem>
              {statuses.map((status) => (
                <SelectItem key={status} value={status}>{statusLabels[status]}</SelectItem>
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
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {(isPending || (vocabularyPending && !isError)) && (
          <p role="status" className="p-4 text-sm text-muted-foreground">Cargando inventario…</p>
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
        {!isPending && !isError && groups.map((group) => (
          <section key={group.project?.id ?? 'none'} className="mb-4">
            <h2 className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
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
