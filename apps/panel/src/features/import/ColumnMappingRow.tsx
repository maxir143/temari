import {
  CSV_SEPARATOR_OPTIONS,
  CSV_TARGET_FIELDS,
  type CsvFieldTrace,
  type CsvSeparator,
  type CsvSourceMode,
  type CsvTarget,
} from '@temari/contracts';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Switch } from '../../components/ui/switch';
import { SourceTrace } from './SourceTrace';
import { TransformEditor } from './TransformEditor';
import { columnLabel, fieldLabel, isMapped, MODE_LABELS, type FieldDraft } from './mapping';

const MODES: CsvSourceMode[] = ['single', 'chain', 'concat', 'constant'];

/** Buscar columnas sin importar mayúsculas ni acentos. */
function normalize(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

export function ColumnMappingRow({
  field,
  target,
  columns,
  trace,
  sampleLoading,
  sampleError,
  onChange,
}: {
  field: FieldDraft;
  target: CsvTarget;
  columns: string[];
  trace: CsvFieldTrace | undefined;
  sampleLoading: boolean;
  sampleError: string | undefined;
  onChange: (next: FieldDraft) => void;
}) {
  const id = `csv-target-${field.target.replaceAll('.', '-')}`;
  const targetLabel = fieldLabel(target, field.target);
  const booleanTarget = CSV_TARGET_FIELDS[target].find((entry) => entry.path === field.target)?.type === 'boolean';
  const available = columns.filter((column) => !field.columns.includes(column));
  const [search, setSearch] = useState('');
  const matches = available.filter((column) => normalize(column).includes(normalize(search.trim())));
  // Con archivos de cientos de columnas solo se listan las primeras hasta que se busca.
  const shown = matches.slice(0, search.trim() === '' ? 8 : 30);
  const addDisabled = available.length === 0 || field.columns.length >= 5;

  function setMode(mode: CsvSourceMode) {
    // Cambiar a una sola columna deja la primera; valor fijo deja de leer columnas.
    onChange({
      ...field,
      mode,
      columns: mode === 'constant' ? [] : mode === 'single' ? field.columns.slice(0, 1) : field.columns,
      value: mode === 'constant'
        ? field.value !== '' ? field.value : booleanTarget ? 'false' : ''
        : '',
    });
  }

  function addColumn(column: string) {
    if (column === '' || field.columns.includes(column) || field.columns.length >= 5) return;
    onChange({ ...field, columns: [...field.columns, column] });
    setSearch('');
  }

  function move(index: number, delta: -1 | 1) {
    const next = [...field.columns];
    const swap = index + delta;
    if (swap < 0 || swap >= next.length) return;
    [next[index], next[swap]] = [next[swap]!, next[index]!];
    onChange({ ...field, columns: next });
  }

  return (
    <li className="grid gap-3 border border-hairline p-3 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
      <div className="space-y-1">
        <p className="text-sm font-semibold">{targetLabel}</p>
        <p className="font-mono text-[11px] text-muted-foreground break-all">{field.target}</p>
        {isMapped(field) ? (
          <Badge variant="secondary">{MODE_LABELS[field.mode]}</Badge>
        ) : (
          <Badge variant="outline">Sin mapear</Badge>
        )}
      </div>

      <div className="space-y-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor={`${id}-mode`}>
                Origen del valor<span className="sr-only"> para {targetLabel}</span>
              </Label>
              <Select value={field.mode} onValueChange={(value) => setMode(value as CsvSourceMode)}>
                <SelectTrigger id={`${id}-mode`} size="sm" className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>{MODE_LABELS[mode]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {field.mode === 'concat' && (
              <div className="space-y-1">
                <Label htmlFor={`${id}-separator`}>
                  Separador<span className="sr-only"> para {targetLabel}</span>
                </Label>
                <Select
                  value={field.separator === '' ? 'none' : field.separator}
                  onValueChange={(value) =>
                    onChange({ ...field, separator: (value === 'none' ? '' : value) as CsvSeparator })
                  }
                >
                  <SelectTrigger id={`${id}-separator`} size="sm" className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CSV_SEPARATOR_OPTIONS.map((option) => (
                      <SelectItem key={option.label} value={option.value || 'none'}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {field.mode === 'constant' ? (
              <div className="space-y-1">
                <Label htmlFor={`${id}-constant`}>
                  Valor fijo<span className="sr-only"> para {targetLabel}</span>
                </Label>
                {booleanTarget ? (
                  <div className="flex items-center gap-2">
                    <Switch
                      id={`${id}-constant`}
                      checked={field.value === 'true'}
                      onCheckedChange={(checked) =>
                        onChange({ ...field, value: checked ? 'true' : 'false' })
                      }
                    />
                    <span className="text-xs text-muted-foreground">
                      {field.value === 'true' ? 'Sí' : 'No'}
                    </span>
                  </div>
                ) : (
                  <Input
                    id={`${id}-constant`}
                    value={field.value}
                    placeholder="Valor para todas las filas"
                    maxLength={500}
                    className="h-7 w-48 text-xs"
                    onChange={(event) => onChange({ ...field, value: event.target.value })}
                  />
                )}
              </div>
            ) : (
              <div className="space-y-1">
                <Label htmlFor={`${id}-search`}>
                  Añadir columna<span className="sr-only"> para {targetLabel}</span>
                </Label>
                <Input
                  id={`${id}-search`}
                  value={search}
                  placeholder="Buscar columna"
                  disabled={addDisabled}
                  className="h-7 w-48 text-xs"
                  onChange={(event) => setSearch(event.target.value)}
                />
                {!addDisabled && (
                  <ul aria-label={`Columnas disponibles para ${targetLabel}`} className="max-h-40 w-56 overflow-y-auto border border-hairline">
                    {matches.length === 0 ? (
                      <li className="px-2 py-1 text-xs text-muted-foreground">Sin coincidencias</li>
                    ) : (
                      shown.map((column) => (
                        <li key={column}>
                          <button
                            type="button"
                            className="relative w-full truncate px-2 py-1 text-left font-mono text-xs hover:bg-muted"
                            onClick={() => addColumn(column)}
                          >
                            {columnLabel(column)}
                            <span className="sr-only"> para {targetLabel}</span>
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                )}
              </div>
            )}
          </div>

          {field.mode === 'constant' ? (
            <p className="text-xs text-muted-foreground">
              Sin columna: este valor se aplica a todas las filas.
            </p>
          ) : field.columns.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Sin columna: este campo queda sin mapear.
            </p>
          ) : (
            <ol aria-label={`Columnas de origen de ${targetLabel}`} className="flex flex-wrap gap-1.5">
              {field.columns.map((column, index) => (
                <li
                  key={column}
                  className="flex items-center gap-1 border border-hairline bg-card py-0.5 pl-2 pr-1"
                >
                  <span aria-hidden="true" className="font-mono text-[11px] text-muted-foreground">
                    {index + 1}
                  </span>
                  <span className="font-mono text-xs">{columnLabel(column)}</span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Subir ${columnLabel(column)} de ${targetLabel}`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Bajar ${columnLabel(column)} de ${targetLabel}`}
                    disabled={index === field.columns.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Quitar ${columnLabel(column)} de ${targetLabel}`}
                    onClick={() =>
                      onChange({ ...field, columns: field.columns.filter((item) => item !== column) })
                    }
                  >
                    <X aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ol>
          )}

          {isMapped(field) && (
            <SourceTrace
              trace={trace}
              mode={field.mode}
              loading={sampleLoading}
              error={sampleError}
            />
          )}
        </div>

        <TransformEditor
          idPrefix={id}
          targetLabel={targetLabel}
          transforms={field.transforms}
          columns={columns}
          onChange={(transforms) => onChange({ ...field, transforms })}
        />
      </div>
    </li>
  );
}
