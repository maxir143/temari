import { TRANSFORM_OP_META, type CsvTransform, type CsvValueKind } from '@temari/contracts';
import { X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';

// Los ops admiten lo que produce el anterior: ver TRANSFORM_OP_META (contracts).
// Las celdas crudas son texto, así que toda cadena empieza ahí — igual que invalidChains en core.
function currentKind(transforms: CsvTransform[]): CsvValueKind {
  let kind: CsvValueKind = 'text';
  for (const transform of transforms) kind = TRANSFORM_OP_META[transform.op].output;
  return kind;
}

const OP_ORDER: CsvTransform['op'][] = [
  'trim',
  'lower',
  'upper',
  'parse_number',
  'parse_date',
  'parse_bool',
  'concat',
  'split',
  'replace',
  'enum_remap',
  'default',
  'empty_if',
];

function newTransform(op: CsvTransform['op']): CsvTransform {
  switch (op) {
    case 'concat':
      return { op, separator: ' ', from: [] };
    case 'split':
      return { op, separator: ',', index: 0 };
    case 'replace':
      return { op, find: '', replaceWith: '' };
    case 'enum_remap':
      return { op, map: {} };
    case 'default':
      return { op, value: '' };
    case 'empty_if':
      return { op, values: [] };
    case 'parse_date':
      return { op };
    case 'trim':
    case 'lower':
    case 'upper':
    case 'parse_number':
    case 'parse_bool':
      return { op };
  }
}

function EnumRemapEditor({
  transform,
  idPrefix,
  targetLabel,
  onChange,
}: {
  transform: Extract<CsvTransform, { op: 'enum_remap' }>;
  idPrefix: string;
  targetLabel: string;
  onChange: (next: CsvTransform) => void;
}) {
  const entries: [string, string][] = Object.entries(transform.map);
  const rows: [string, string][] = [...entries, ['', '']];

  function rename(oldKey: string, nextKey: string): void {
    const next: Record<string, string> = { ...transform.map };
    const value = next[oldKey] ?? '';
    if (oldKey !== '') delete next[oldKey];
    const key = nextKey.trim();
    if (key !== '') next[key] = value;
    onChange({ ...transform, map: next });
  }

  function setValue(key: string, value: string): void {
    if (key === '') return;
    onChange({ ...transform, map: { ...transform.map, [key]: value } });
  }

  function remove(key: string): void {
    const next: Record<string, string> = { ...transform.map };
    delete next[key];
    onChange({ ...transform, map: next });
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Valor en el archivo → valor que se guarda. Lo que no aparezca aquí es un error de fila.
      </p>
      <ul className="space-y-1">
        {rows.map(([key, value], index) => (
          // Índice como key a propósito: renombrar una clave no debe perder el foco.
          <li key={index} className="flex items-center gap-1">
            <Input
              aria-label={`Valor de origen ${index + 1} de ${targetLabel}`}
              placeholder="valor en el archivo"
              maxLength={120}
              value={key}
              className="h-7 font-mono text-xs"
              onChange={(event) => rename(key, event.target.value)}
            />
            <span aria-hidden="true" className="text-xs text-muted-foreground">→</span>
            <Input
              aria-label={`Valor guardado ${index + 1} de ${targetLabel}`}
              placeholder="valor guardado"
              maxLength={500}
              value={value}
              className="h-7 font-mono text-xs"
              disabled={key === ''}
              onChange={(event) => setValue(key, event.target.value)}
            />
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Quitar equivalencia ${key || index + 1} de ${targetLabel}`}
              disabled={key === ''}
              onClick={() => remove(key)}
            >
              <X aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      <div className="space-y-1">
        <label htmlFor={`${idPrefix}-enum-default`} className="text-xs text-muted-foreground">
          Valor para claves sin equivalencia (opcional)
          <span className="sr-only"> para {targetLabel}</span>
        </label>
        <Input
          id={`${idPrefix}-enum-default`}
          value={transform.default ?? ''}
          className="h-7 text-xs"
          onChange={(event) =>
            onChange({
              ...transform,
              default: event.target.value === '' ? undefined : event.target.value,
            })
          }
        />
      </div>
    </div>
  );
}

function TransformArgs({
  transform,
  columns,
  idPrefix,
  targetLabel,
  onChange,
}: {
  transform: CsvTransform;
  columns: string[];
  idPrefix: string;
  targetLabel: string;
  onChange: (next: CsvTransform) => void;
}) {
  switch (transform.op) {
    case 'parse_date':
      return (
        <Input
          aria-label={`Formato de fecha de ${targetLabel}`}
          maxLength={24}
          placeholder="dd/mm/yyyy"
          value={transform.format ?? ''}
          className="h-7 font-mono text-xs"
          onChange={(event) =>
            onChange({
              ...transform,
              ...(event.target.value === '' ? { format: undefined } : { format: event.target.value }),
            })
          }
        />
      );
    case 'concat':
      return (
        <div className="flex flex-wrap items-center gap-1">
          <Input
            aria-label={`Columnas a concatenar de ${targetLabel}`}
            placeholder="Nombre, Apellido"
            list={`${idPrefix}-columns`}
            value={transform.from.join(', ')}
            className="h-7 min-w-40 flex-1 font-mono text-xs"
            onChange={(event) =>
              onChange({
                ...transform,
                from: event.target.value
                  .split(',')
                  .map((column) => column.trim())
                  .filter(Boolean)
                  .slice(0, 10),
              })
            }
          />
          <Input
            aria-label={`Separador de ${targetLabel}`}
            placeholder="separador"
            value={transform.separator}
            maxLength={10}
            className="h-7 w-24 font-mono text-xs"
            onChange={(event) => onChange({ ...transform, separator: event.target.value })}
          />
          <datalist id={`${idPrefix}-columns`}>
            {columns.map((column) => (
              <option key={column} value={column} />
            ))}
          </datalist>
        </div>
      );
    case 'split':
      return (
        <div className="flex flex-wrap items-center gap-1">
          <Input
            aria-label={`Separador para dividir de ${targetLabel}`}
            placeholder="separador"
            value={transform.separator}
            maxLength={10}
            className="h-7 w-24 font-mono text-xs"
            onChange={(event) => onChange({ ...transform, separator: event.target.value })}
          />
          <Input
            aria-label={`Posición a tomar de ${targetLabel}`}
            type="number"
            min={0}
            max={50}
            value={transform.index}
            className="h-7 w-20 font-mono text-xs"
            onChange={(event) =>
              onChange({ ...transform, index: Math.max(0, Number(event.target.value) || 0) })
            }
          />
        </div>
      );
    case 'replace':
      return (
        <div className="flex flex-wrap items-center gap-1">
          <Input
            aria-label={`Texto a reemplazar de ${targetLabel}`}
            placeholder="buscar"
            maxLength={120}
            value={transform.find}
            className="h-7 w-32 font-mono text-xs"
            onChange={(event) => onChange({ ...transform, find: event.target.value })}
          />
          <Input
            aria-label={`Texto de reemplazo de ${targetLabel}`}
            placeholder="reemplazar por"
            maxLength={120}
            value={transform.replaceWith}
            className="h-7 w-32 font-mono text-xs"
            onChange={(event) => onChange({ ...transform, replaceWith: event.target.value })}
          />
        </div>
      );
    case 'enum_remap':
      return (
        <EnumRemapEditor
          transform={transform}
          idPrefix={idPrefix}
          targetLabel={targetLabel}
          onChange={onChange}
        />
      );
    case 'default':
      return (
        <Input
          aria-label={`Valor por defecto de ${targetLabel}`}
          placeholder="valor cuando la celda viene vacía"
          maxLength={500}
          value={transform.value}
          className="h-7 text-xs"
          onChange={(event) => onChange({ ...transform, value: event.target.value })}
        />
      );
    case 'empty_if':
      return (
        <Input
          aria-label={`Valores que cuentan como vacío de ${targetLabel}`}
          placeholder="N/A, -, sin dato"
          value={transform.values.join(', ')}
          className="h-7 text-xs"
          onChange={(event) =>
            onChange({
              ...transform,
              values: event.target.value
                .split(',')
                .map((value) => value.trim())
                .filter(Boolean)
                .slice(0, 20),
            })
          }
        />
      );
    case 'trim':
    case 'lower':
    case 'upper':
    case 'parse_number':
    case 'parse_bool':
      return null;
  }
}

export function TransformEditor({
  transforms,
  columns,
  idPrefix,
  targetLabel,
  onChange,
}: {
  transforms: CsvTransform[];
  columns: string[];
  idPrefix: string;
  targetLabel: string;
  onChange: (next: CsvTransform[]) => void;
}) {
  const kind = currentKind(transforms);
  const available = OP_ORDER.filter(
    (op) =>
      !transforms.some((transform) => transform.op === op) &&
      (TRANSFORM_OP_META[op].input === 'any' || TRANSFORM_OP_META[op].input === kind),
  );

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">Transformaciones</p>
      {transforms.length === 0 ? (
        <p className="text-xs text-muted-foreground">Sin transformaciones: se usa el valor tal cual.</p>
      ) : (
        <ul className="space-y-2">
          {transforms.map((transform, index) => (
            <li key={`${transform.op}-${index}`} className="space-y-2 border border-hairline bg-card px-2 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-[0.06em]">
                  {TRANSFORM_OP_META[transform.op].label}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Quitar transformación ${TRANSFORM_OP_META[transform.op].label} de ${targetLabel}`}
                  onClick={() => onChange(transforms.filter((_, position) => position !== index))}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <TransformArgs
                transform={transform}
                columns={columns}
                idPrefix={`${idPrefix}-${index}`}
                targetLabel={targetLabel}
                onChange={(next) =>
                  onChange(transforms.map((item, position) => (position === index ? next : item)))
                }
              />
            </li>
          ))}
        </ul>
      )}
      {available.length > 0 && (
        <Select
          value=""
          onValueChange={(op) => {
            if (OP_ORDER.includes(op as CsvTransform['op'])) {
              onChange([...transforms, newTransform(op as CsvTransform['op'])]);
            }
          }}
        >
          <SelectTrigger size="sm" aria-label={`Añadir transformación a ${targetLabel}`} className="w-56">
            <SelectValue placeholder="Añadir transformación" />
          </SelectTrigger>
          <SelectContent>
            {available.map((op) => (
              <SelectItem key={op} value={op}>
                {TRANSFORM_OP_META[op].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}
