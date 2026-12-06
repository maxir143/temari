import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Input } from '../../components/ui/input';
import { query } from '../../lib/api';
type LeadContact = {
  name: string | null;
  primary_phone: string | null;
  primary_email: string | null;
};

export function leadTitle(lead: LeadContact): string {
  return lead.name?.trim() || lead.primary_phone || lead.primary_email || 'Lead sin nombre';
}

function contact(lead: LeadContact): string {
  return lead.primary_phone || lead.primary_email || 'Sin contacto';
}

/** Display hint only: the command validates the reserved contact authoritatively. */
function reserved(lead: LeadContact): boolean {
  const email = lead.primary_email?.toLowerCase() ?? '';
  if (email.endsWith('@example.com')) return true;
  const digits = (lead.primary_phone ?? '').replace(/\D/g, '');
  return /(?:^52)?555555\d{4}$/.test(digits);
}

export function LeadPicker({
  selectedId,
  onSelect,
}: {
  selectedId: string;
  onSelect: (leadId: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Distinct from the inbox's leadKeys.list({}): that query stores pages, not items.
  const leads = useQuery({
    queryKey: ['lead.list', 'simulator', { limit: 100, q: term }],
    queryFn: () => query('lead.list', { limit: 100, q: term || undefined }),
  });
  const items = leads.data?.items ?? [];

  return (
    <section className="shrink-0 space-y-2 border-b border-border bg-card p-3" aria-label="Elegir lead">
      <Input
        type="search"
        className="h-9"
        aria-label="Buscar leads"
        placeholder="Buscar por nombre, teléfono o correo"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <label htmlFor="sim-lead" className="text-sm font-medium">Lead</label>
      <select
        id="sim-lead"
        className="h-9 w-full border border-input bg-background px-2 text-sm"
        value={selectedId}
        disabled={leads.isPending || leads.isError}
        onChange={(event) => onSelect(event.target.value)}
      >
        <option value="">Selecciona un lead</option>
        {items.map((lead) => (
          <option key={lead.id} value={lead.id}>
            {leadTitle(lead)} · {contact(lead)}{reserved(lead) ? ' · de prueba' : ''}
          </option>
        ))}
      </select>
      {leads.isPending && <p role="status" className="text-xs text-muted-foreground">Cargando leads…</p>}
      {leads.isError && (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-destructive">No pudimos cargar los leads.</p>
          <button
            type="button"
            className="text-xs text-primary underline underline-offset-4"
            onClick={() => void leads.refetch()}
          >
            Reintentar
          </button>
        </div>
      )}
      {!leads.isPending && !leads.isError && items.length === 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          {term ? 'No hay leads que coincidan con la búsqueda.' : 'Aún no hay leads. Créalos en la bandeja antes de simular.'}
        </p>
      )}
    </section>
  );
}
