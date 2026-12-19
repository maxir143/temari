import type { ReactNode } from 'react';
import { SPEC_CATALOG } from '@temari/contracts';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import type { PropertyGet } from './propertyFormModel';

type SpecKey = keyof typeof SPEC_CATALOG;
type InheritedSpec = PropertyGet['specs'][number];
type SpecScope = InheritedSpec['scope'];

// Radix no acepta SelectItem con value ''; los vacíos usan este centinela.
const NONE = 'none';

const SPEC_GROUP_LABELS: Record<SpecScope, string> = {
  unit: 'Características',
  group: 'Amenidades',
};

const UNIT_DISPLAY: Record<string, string> = {
  m2: 'm²',
  'kWh/m2/year': 'kWh/m²·año',
  'kgCO2/m2/year': 'kg CO₂/m²·año',
};

const formatUnit = (unit: string): string => UNIT_DISPLAY[unit] ?? unit;

/** El vocabulario da minúsculas; las etiquetas de campo van en mayúscula inicial. */
const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 border-t border-foreground pt-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function formatSpec(spec: InheritedSpec, label: (key: string) => string): string {
  if (typeof spec.value === 'boolean') return spec.value ? 'Sí' : 'No';
  if (typeof spec.value === 'string') {
    const entry = SPEC_CATALOG[spec.key as SpecKey];
    return entry?.type === 'enum' ? label(`spec.${spec.key}.${spec.value}`) : spec.value;
  }
  return `${spec.value}${spec.unit ? ` ${formatUnit(spec.unit)}` : ''}`;
}

function InheritedRow({ spec, label }: { spec: InheritedSpec; label: (key: string) => string }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <span>{cap(label(`spec.${spec.key}`))}: {formatSpec(spec, label)}</span>
      <Badge variant="secondary">Heredado</Badge>
    </div>
  );
}

export function SpecsEditor({ kind, specs, inherited, currency, label, error, onSpecChange }: {
  kind: 'terrain' | 'house' | 'building' | 'unit' | 'development';
  specs: Record<string, string>;
  inherited: InheritedSpec[];
  currency: string;
  label: (key: string) => string;
  error?: string;
  onSpecChange: (specs: Record<string, string>) => void;
}) {
  // Amenidades de contenedor (grupo) o características de la propiedad (unidad).
  const scope: SpecScope = kind === 'building' || kind === 'development' ? 'group' : 'unit';
  const keys = (Object.keys(SPEC_CATALOG) as SpecKey[])
    .filter((key) => (SPEC_CATALOG[key].scopes as readonly string[]).includes(scope));
  const setSpec = (key: SpecKey, raw: string): void => onSpecChange({ ...specs, [key]: raw });

  const renderKey = (key: SpecKey): ReactNode => {
    const entry = SPEC_CATALOG[key];
    const raw = specs[key] ?? '';
    const fieldLabel = cap(label(`spec.${key}`));
    if (entry.type === 'bool') {
      return (
        <label key={key} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={raw === 'true'}
            onChange={(event) => setSpec(key, event.target.checked ? 'true' : '')}
          />
          {fieldLabel}
        </label>
      );
    }
    if (entry.type === 'enum') {
      return (
        <div key={key} className="space-y-1">
          <Label htmlFor={`pf-spec-${key}`}>{fieldLabel}</Label>
          <Select value={raw || undefined} onValueChange={(value) => setSpec(key, value === NONE ? '' : value)}>
            <SelectTrigger id={`pf-spec-${key}`} className="w-full"><SelectValue placeholder="Elegir" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Sin especificar</SelectItem>
              {entry.values.map((value) => (
                <SelectItem key={value} value={value}>{label(`spec.${key}.${value}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      );
    }
    return (
      <div key={key} className="space-y-1">
        <Label htmlFor={`pf-spec-${key}`}>{fieldLabel}</Label>
        <div className="flex items-center gap-2">
          <Input
            id={`pf-spec-${key}`}
            type="number"
            step={entry.type === 'count' || entry.type === 'year' ? 1 : 'any'}
            value={raw}
            onChange={(event) => setSpec(key, event.target.value)}
          />
          {'unit' in entry && (
            <span className="shrink-0 text-xs text-muted-foreground">{formatUnit(entry.unit)}</span>
          )}
        </div>
      </div>
    );
  };

  const boolKeys = keys.filter((key) => SPEC_CATALOG[key].type === 'bool');
  const enumKeys = keys.filter((key) => SPEC_CATALOG[key].type === 'enum');
  const numericKeys = keys.filter((key) => {
    const type = SPEC_CATALOG[key].type;
    return type !== 'bool' && type !== 'enum';
  });
  const inheritedScopes: SpecScope[] = ['unit', 'group'];
  const inheritedSpecs = (target: SpecScope) => inherited.filter((spec) => spec.scope === target);

  return (
    <Section title="Características y amenidades">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <h3 className="text-sm font-medium">{SPEC_GROUP_LABELS[scope]}</h3>
      <div className="space-y-4">
        {numericKeys.length > 0 && (
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            {numericKeys.map(renderKey)}
          </div>
        )}
        {enumKeys.length > 0 && (
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            {enumKeys.map(renderKey)}
          </div>
        )}
        {boolKeys.length > 0 && (
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            {boolKeys.map(renderKey)}
          </div>
        )}
      </div>
      {inherited.length > 0 && (
        <div className="space-y-2 border-t border-hairline pt-4">
          {inheritedScopes.map((target) => {
            const rows = inheritedSpecs(target);
            if (rows.length === 0) return null;
            return (
              <div key={target} className="space-y-2">
                <h3 className="text-sm font-medium">{SPEC_GROUP_LABELS[target]}</h3>
                {rows.map((spec) => (
                  <InheritedRow key={`${spec.scope}:${spec.key}`} spec={spec} label={label} />
                ))}
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
