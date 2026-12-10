import type { CsvFieldTrace, CsvSourceMode } from '@temari/contracts';

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

const OP_LABELS: Record<string, string> = {
  trim: 'recortar',
  lower: 'minúsculas',
  upper: 'mayúsculas',
  parse_number: 'número',
  parse_date: 'fecha',
  parse_bool: 'booleano',
  concat: 'concatenar',
  split: 'dividir',
  replace: 'reemplazar',
  enum_remap: 'equivalencias',
  default: 'valor por defecto',
  empty_if: 'vacío si',
};

/**
 * Muestra en vivo qué valor sale de las columnas elegidas y qué hace cada
 * transformación. Viene de la misma vista previa compartida de la página.
 */
export function SourceTrace({
  trace,
  mode,
  loading,
  error,
}: {
  trace: CsvFieldTrace | undefined;
  mode: CsvSourceMode;
  loading: boolean;
  error: string | undefined;
}) {
  if (error) {
    return <p role="alert" className="text-xs text-destructive">{error}</p>;
  }
  if (loading) {
    return (
      <div
        aria-busy="true"
        aria-label="Calculando el valor de ejemplo"
        className="h-6 w-full animate-pulse bg-muted"
      />
    );
  }
  if (!trace?.source) {
    return <p className="text-xs text-muted-foreground">Sin ejemplo todavía.</p>;
  }

  const { source, steps } = trace;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      {mode !== 'single' && (
        <span className="flex flex-wrap items-center gap-1">
          {source.columns.map((entry, index) => (
            <span
              key={`${entry.column}-${index}`}
              className="border border-border px-1 font-mono text-[11px] text-muted-foreground"
            >
              {entry.column}: {formatValue(entry.value)}
            </span>
          ))}
          <span aria-hidden="true" className="text-muted-foreground">→</span>
        </span>
      )}
      <span className="font-mono">{formatValue(source.resolved)}</span>
      {(steps ?? []).map((step, index) => (
        <span
          key={`${step.op}-${index}`}
          className="border border-border px-1 font-mono text-[11px] text-muted-foreground"
        >
          {OP_LABELS[step.op] ?? step.op}: {formatValue(step.before)} → {formatValue(step.after)}
        </span>
      ))}
    </div>
  );
}
