import type { CsvFieldTrace, CsvSourceMode, CsvTarget } from '@temari/contracts';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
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
import { SourceTrace } from './SourceTrace';
import { TransformEditor } from './TransformEditor';
import { columnLabel, fieldLabel, MODE_LABELS, type FieldDraft } from './mapping';

const MODES: CsvSourceMode[] = ['single', 'chain', 'concat'];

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
  const available = columns.filter((column) => !field.columns.includes(column));

  function setMode(mode: CsvSourceMode) {
    // Cambiar a una sola columna deja la primera: el resto deja de leerse.
    onChange({
      ...field,
      mode,
      columns: mode === 'single' ? field.columns.slice(0, 1) : field.columns,
    });
  }

  function addColumn(column: string) {
    if (column === '' || field.columns.includes(column) || field.columns.length >= 5) return;
    onChange({ ...field, columns: [...field.columns, column] });
  }

  function move(index: number, delta: -1 | 1) {
    const next = [...field.columns];
    const swap = index + delta;
    if (swap < 0 || swap >= next.length) return;
    [next[index], next[swap]] = [next[swap]!, next[index]!];
    onChange({ ...field, columns: next });
  }

  return (
    <li className="grid gap-3 border border-border p-3 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
      <div className="space-y-1">
        <p className="text-sm font-semibold">{fieldLabel(target, field.target)}</p>
        <p className="font-mono text-[11px] text-muted-foreground break-all">{field.target}</p>
        {field.columns.length === 0 ? (
          <Badge variant="outline">Sin mapear</Badge>
        ) : (
          <Badge variant="secondary">{MODE_LABELS[field.mode]}</Badge>
        )}
      </div>

      <div className="space-y-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor={`${id}-mode`}>Origen del valor</Label>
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
                <Label htmlFor={`${id}-separator`}>Separador</Label>
                <Input
                  id={`${id}-separator`}
                  value={field.separator}
                  placeholder=", "
                  maxLength={10}
                  aria-invalid={field.columns.length > 0 && field.separator === ''}
                  className="h-7 w-24 font-mono text-xs"
                  onChange={(event) => onChange({ ...field, separator: event.target.value })}
                />
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor={`${id}-add`}>Añadir columna</Label>
              <Select
                value=""
                disabled={available.length === 0 || field.columns.length >= 5}
                onValueChange={addColumn}
              >
                <SelectTrigger id={`${id}-add`} size="sm" className="w-48">
                  <SelectValue placeholder="Elegir columna" />
                </SelectTrigger>
                <SelectContent>
                  {available.map((column) => (
                    <SelectItem key={column} value={column}>{columnLabel(column)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {field.columns.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Sin columna: este campo queda sin mapear.
            </p>
          ) : (
            <ol aria-label={`Columnas de origen de ${fieldLabel(target, field.target)}`} className="flex flex-wrap gap-1.5">
              {field.columns.map((column, index) => (
                <li
                  key={column}
                  className="flex items-center gap-1 border border-border bg-card py-0.5 pl-2 pr-1"
                >
                  <span aria-hidden="true" className="font-mono text-[11px] text-muted-foreground">
                    {index + 1}
                  </span>
                  <span className="font-mono text-xs">{columnLabel(column)}</span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Subir ${columnLabel(column)}`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Bajar ${columnLabel(column)}`}
                    disabled={index === field.columns.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Quitar ${columnLabel(column)}`}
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

          {field.columns.length > 0 && (
            <SourceTrace
              trace={trace}
              mode={field.mode}
              loading={sampleLoading}
              error={sampleError}
            />
          )}
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor={`${id}-default`}>Valor por defecto (opcional)</Label>
            <Input
              id={`${id}-default`}
              value={field.defaultValue}
              placeholder="si el origen viene vacío"
              maxLength={500}
              className="h-7 w-44 text-xs"
              onChange={(event) => onChange({ ...field, defaultValue: event.target.value })}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor={`${id}-nullif`}>Tratar como vacío (opcional)</Label>
            <Input
              id={`${id}-nullif`}
              value={field.nullIf}
              placeholder="N/A, -, sin dato"
              className="h-7 w-48 text-xs"
              onChange={(event) => onChange({ ...field, nullIf: event.target.value })}
            />
          </div>
        </div>

        <TransformEditor
          idPrefix={id}
          transforms={field.transforms}
          columns={columns}
          onChange={(transforms) => onChange({ ...field, transforms })}
        />
      </div>
    </li>
  );
}
