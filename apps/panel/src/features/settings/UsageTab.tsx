import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Skeleton } from '../../components/loading';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { query } from '../../lib/api';
import { settingsKeys } from './keys';

type RangeDays = 7 | 30 | 90;

const numberFormat = new Intl.NumberFormat('es-MX');
const dayFormat = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const providerLabels: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  openai_compatible: 'Compatible con OpenAI',
};

const slotLabels: Record<string, string> = {
  chat: 'Chat',
  images: 'Imágenes',
  audio: 'Audio',
  transcripts: 'Transcripciones',
};

const columns = [
  'Día', 'Proveedor', 'Modelo', 'Slot', 'Llamadas', 'Errores', 'Entrada', 'Salida',
  'Caché lectura', 'Caché escritura', 'Razonamiento',
] as const;

const numericColumns = new Set<string>([
  'Llamadas', 'Errores', 'Entrada', 'Salida', 'Caché lectura', 'Caché escritura', 'Razonamiento',
]);

function formatCount(value: number): string {
  return numberFormat.format(value);
}

function formatDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? day : dayFormat.format(date);
}

function rangeFor(days: RangeDays): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - (days - 1));
  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
  };
}

export function UsageTab() {
  const [days, setDays] = useState<RangeDays>(30);
  const range = rangeFor(days);
  const usage = useQuery({
    queryKey: settingsKeys.usage(range.from, range.to),
    queryFn: () => query('usage.summary', range),
  });

  return (
    <section aria-labelledby="uso-title" className="border-t border-foreground pt-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="uso-title" className="text-base font-semibold">Uso</h2>
          <p className="text-sm text-muted-foreground">
            Tokens consumidos por el asistente, agrupados por día y modelo.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="usage-range">Periodo</Label>
          <Select value={String(days)} onValueChange={(value) => setDays(Number(value) as RangeDays)}>
            <SelectTrigger id="usage-range" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Últimos 7 días</SelectItem>
              <SelectItem value="30">Últimos 30 días</SelectItem>
              <SelectItem value="90">Últimos 90 días</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {usage.isPending && <Skeleton label="Cargando el uso…" className="h-48" />}
      {usage.isError && (
        <p role="alert" className="text-sm text-destructive">
          No pudimos cargar el uso del modelo.
        </p>
      )}
      {usage.data && usage.data.rows.length === 0 && (
        <Card className="gap-2 py-10 text-center">
          <CardDescription>Aún no hay llamadas de modelo en este periodo.</CardDescription>
        </Card>
      )}
      {usage.data && usage.data.rows.length > 0 && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            {usage.data.totals.map((total) => (
              <Card key={total.provider} className="gap-3 border border-hairline bg-card py-4">
                <CardHeader>
                  <CardTitle>{providerLabels[total.provider] ?? total.provider}</CardTitle>
                  <CardDescription>
                    {formatCount(total.calls)} llamadas · {formatCount(total.error_calls)} con error
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">Entrada</dt>
                    <dd className="text-right tabular-nums">{formatCount(total.input_tokens)}</dd>
                    <dt className="text-muted-foreground">Salida</dt>
                    <dd className="text-right tabular-nums">{formatCount(total.output_tokens)}</dd>
                    <dt className="text-muted-foreground">Caché lectura</dt>
                    <dd className="text-right tabular-nums">{formatCount(total.cache_read_tokens)}</dd>
                    <dt className="text-muted-foreground">Caché escritura</dt>
                    <dd className="text-right tabular-nums">{formatCount(total.cache_write_tokens)}</dd>
                    <dt className="text-muted-foreground">Razonamiento</dt>
                    <dd className="text-right tabular-nums">{formatCount(total.reasoning_tokens)}</dd>
                  </dl>
                </CardContent>
              </Card>
            ))}
          </div>

          <div
            className="overflow-x-auto border border-hairline"
            tabIndex={0}
            aria-label="Uso por día y modelo"
          >
            <table className="w-full text-left text-sm" aria-label="Uso por día y modelo">
              <caption className="sr-only">Tokens de modelo por día, proveedor, modelo y slot</caption>
              <thead>
                <tr className="border-b border-hairline">
                  {columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className={`whitespace-nowrap px-2 py-1 font-mono text-[11px] uppercase text-muted-foreground ${
                        numericColumns.has(column) ? 'text-right' : ''
                      }`}
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {usage.data.rows.map((row) => (
                  <tr
                    key={`${row.day}-${row.provider}-${row.model}-${row.slot}`}
                    className="border-b border-hairline last:border-b-0"
                  >
                    <td className="whitespace-nowrap px-2 py-1">{formatDay(row.day)}</td>
                    <td className="whitespace-nowrap px-2 py-1">
                      {providerLabels[row.provider] ?? row.provider}
                    </td>
                    <td className="break-all px-2 py-1 font-mono text-xs">{row.model}</td>
                    <td className="whitespace-nowrap px-2 py-1">{slotLabels[row.slot] ?? row.slot}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCount(row.calls)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCount(row.error_calls)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCount(row.input_tokens)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCount(row.output_tokens)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCount(row.cache_read_tokens)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCount(row.cache_write_tokens)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatCount(row.reasoning_tokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
