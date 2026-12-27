import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { stageLabels, tagLabels } from './labels';
import type { Attention, ListFilters, Stage, Tag } from './types';

const chips: { value: Attention | undefined; label: string }[] = [
  { value: undefined, label: 'Todos' },
  { value: 'handoff', label: 'Requieren atención' },
  { value: 'opt_out_requested', label: 'Pidieron baja' },
];

export function LeadFilters({
  filters,
  onPatch,
}: {
  filters: ListFilters;
  onPatch: (patch: Partial<ListFilters>) => void;
}) {
  const [search, setSearch] = useState(filters.q ?? '');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const q = search.trim();
      if (q !== (filters.q ?? '')) onPatch({ q: q || undefined });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, filters.q, onPatch]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" aria-label="Filtros de leads">
        {chips.map((chip) => (
          <Button
            key={chip.label}
            variant={filters.attention === chip.value ? 'default' : 'outline'}
            size="sm"
            aria-pressed={filters.attention === chip.value}
            onClick={() => onPatch({ attention: chip.value })}
          >
            {chip.label}
          </Button>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          type="search"
          className="min-w-0 flex-1"
          aria-label="Buscar leads"
          title="Buscar por nombre, teléfono o correo"
          placeholder="Buscar lead"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select
          value={filters.tag ?? 'all'}
          onValueChange={(value) => onPatch({ tag: value === 'all' ? undefined : value as Tag })}
        >
          <SelectTrigger aria-label="Etiqueta" className="w-44">
            <SelectValue>
              Etiqueta: {filters.tag ? tagLabels[filters.tag] : 'Todas'}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todas</SelectItem>
            {(Object.keys(tagLabels) as Tag[]).map((tag) => (
              <SelectItem key={tag} value={tag}>{tagLabels[tag]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filters.stage ?? 'all'}
          onValueChange={(value) => onPatch({ stage: value === 'all' ? undefined : value as Stage })}
        >
          <SelectTrigger aria-label="Etapa" className="w-44">
            <SelectValue>
              Etapa: {filters.stage ? stageLabels[filters.stage] : 'Todas'}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todas</SelectItem>
            {(Object.keys(stageLabels) as Stage[]).map((stage) => (
              <SelectItem key={stage} value={stage}>{stageLabels[stage]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
