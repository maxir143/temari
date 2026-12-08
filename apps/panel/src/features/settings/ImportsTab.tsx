import { useQuery } from '@tanstack/react-query';
import type { importOverview, importRecords } from '@temari/contracts';
import type { z } from 'zod';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Separator } from '../../components/ui/separator';
import {
  fetchBlockedImportRecords,
  fetchImportOverview,
  fetchImportRecords,
  friendlyError,
  settingsKeys,
} from './keys';

type OverviewItem = z.output<typeof importOverview.output>['items'][number];
type RecordItem = z.output<typeof importRecords.output>['items'][number];
type StreamName = OverviewItem['streams'][number]['stream'];

const REFETCH_MS = 30_000;

const sourceLabels: Record<string, string> = {
  easybroker: 'EasyBroker',
  meta_lead_ads: 'Meta Lead Ads',
  google_ads: 'Google Ads',
  csv: 'CSV',
  api: 'API',
  twilio: 'Twilio',
  gmail: 'Gmail',
  outlook: 'Outlook',
  simulated: 'Simulado',
};

const streamLabels: Record<StreamName, string> = {
  properties: 'Propiedades',
  statuses: 'Estados',
  contacts: 'Contactos',
  contact_requests: 'Solicitudes',
};

const recordStatus: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' }> = {
  loaded: { label: 'Cargado', variant: 'default' },
  received: { label: 'En proceso', variant: 'secondary' },
  mapped: { label: 'En proceso', variant: 'secondary' },
  transformed: { label: 'En proceso', variant: 'secondary' },
  blocked: { label: 'Bloqueado', variant: 'destructive' },
};

/** Watermarks are text: a value that is not a date is shown once, never localized. */
function formatDate(value: string | null): string {
  if (!value) return '—';
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return value;
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(time));
}

export function ImportsTab() {
  const overview = useQuery({
    queryKey: settingsKeys.imports,
    queryFn: fetchImportOverview,
    refetchInterval: REFETCH_MS,
  });
  const records = useQuery({
    queryKey: settingsKeys.importRecords,
    queryFn: fetchImportRecords,
    refetchInterval: REFETCH_MS,
  });
  const blocked = useQuery({
    queryKey: settingsKeys.blockedImportRecords,
    queryFn: fetchBlockedImportRecords,
    refetchInterval: REFETCH_MS,
  });

  if (overview.isPending) {
    return <div aria-busy="true" className="h-48 animate-pulse bg-muted" />;
  }
  if (overview.isError) {
    return (
      <div role="alert" className="space-y-3 border border-border p-6 text-sm">
        <p>{friendlyError(overview.error, 'No pudimos cargar las importaciones.')}</p>
        <Button variant="outline" size="sm" onClick={() => void overview.refetch()}>Reintentar</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {overview.data.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Aún no hay conexiones con importaciones.
        </p>
      )}
      {overview.data.items.map((item) => (
        <ImportCard key={item.connection_id} item={item} />
      ))}

      <Separator />

      <RecordsSection
        title="Registros bloqueados"
        empty="Ningún registro bloqueado."
        errorFallback="No pudimos cargar los registros bloqueados."
        query={blocked}
      />

      <Separator />

      <RecordsSection
        title="Registros recientes"
        empty="Todavía no hay registros importados."
        errorFallback="No pudimos cargar los registros de importación."
        query={records}
      />
    </div>
  );
}

type RecordsQuery = {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data?: { items: RecordItem[] };
  refetch: () => unknown;
};

function RecordsSection({ title, empty, errorFallback, query }: {
  title: string;
  empty: string;
  errorFallback: string;
  query: RecordsQuery;
}) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      {query.isPending && <div aria-busy="true" className="h-32 animate-pulse bg-muted" />}
      {query.isError && (
        <div role="alert" className="space-y-3 border border-border p-6 text-sm">
          <p>{friendlyError(query.error, errorFallback)}</p>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Reintentar
          </Button>
        </div>
      )}
      {query.data && query.data.items.length === 0 && (
        <p className="text-sm text-muted-foreground">{empty}</p>
      )}
      {query.data && query.data.items.length > 0 && (
        <div className="overflow-x-auto border border-border">
          <table className="w-full text-sm">
            <thead className="bg-card text-left text-xs uppercase tracking-[0.06em] text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Estado</th>
                <th scope="col" className="px-3 py-2 font-medium">Registro</th>
                <th scope="col" className="px-3 py-2 font-medium">Origen</th>
                <th scope="col" className="px-3 py-2 font-medium">Motivo</th>
                <th scope="col" className="px-3 py-2 font-medium">Actualizado</th>
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((record) => (
                <RecordRow key={record.id} record={record} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ImportCard({ item }: { item: OverviewItem }) {
  const label = sourceLabels[item.source] ?? item.source;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{label}</h2>
        <Badge variant={item.status === 'active' ? 'default' : 'destructive'}>
          {item.status === 'active' ? 'Activa' : 'Deshabilitada'}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {item.counts.properties !== null && (
          <>Propiedades (toda la fuente): {item.counts.properties} · </>
        )}
        Leads importados: {item.counts.leads}
        {' · '}Bloqueados: {item.counts.blocked}
      </p>
      {item.streams.length > 0 && (
        <div className="overflow-x-auto border border-border">
          <table className="w-full text-sm">
            <thead className="bg-card text-left text-xs uppercase tracking-[0.06em] text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Flujo</th>
                <th scope="col" className="px-3 py-2 font-medium">Último avance</th>
                <th scope="col" className="px-3 py-2 font-medium">Último error</th>
              </tr>
            </thead>
            <tbody>
              {item.streams.map((stream) => (
                <tr key={stream.stream} className="border-t border-border align-top">
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    {streamLabels[stream.stream]}
                  </th>
                  <td className="px-3 py-2 text-muted-foreground">
                    {formatDate(stream.since ?? stream.scanSince)}
                  </td>
                  <td className="px-3 py-2">
                    {stream.last_error ? (
                      <span className="text-destructive">
                        {stream.last_error}
                        {stream.last_error_at && (
                          <span className="text-muted-foreground"> · {formatDate(stream.last_error_at)}</span>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function RecordRow({ record }: { record: RecordItem }) {
  const status = recordStatus[record.status] ?? { label: record.status, variant: 'secondary' as const };
  return (
    <tr className={record.status === 'blocked' ? 'border-t border-border bg-destructive/5' : 'border-t border-border'}>
      <td className="px-3 py-2">
        <Badge variant={status.variant}>{status.label}</Badge>
      </td>
      <td className="max-w-[16rem] truncate px-3 py-2 font-mono text-xs" title={record.dedup_key}>
        {record.dedup_key}
      </td>
      <td className="px-3 py-2 text-muted-foreground">{sourceLabels[record.source] ?? record.source}</td>
      <td className="px-3 py-2 text-muted-foreground">{record.reason ?? '—'}</td>
      <td className="px-3 py-2 text-muted-foreground">{formatDate(record.updated_at)}</td>
    </tr>
  );
}
