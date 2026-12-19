import type { ReactNode } from 'react';
import {
  CHARGE_KINDS,
  CHARGE_PERIODS,
  PRICE_BASES,
  RENTAL_INCLUDES,
  RENTAL_PERIODS,
  SALE_FINANCING,
  type OperationType,
} from '@temari/contracts';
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
import type { ChargeForm, OperationForm } from './propertyFormModel';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 border-t border-foreground pt-4">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function RowField({ label, htmlFor, error, children }: { label: string; htmlFor?: string; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">{label}</Label>
      {children}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

export function FinancialsEditor({ operations, charges, currency, label, errors, error, onChange, onChargesChange }: {
  operations: OperationForm[];
  charges: ChargeForm[];
  currency: string;
  label: (key: string) => string;
  errors: Record<string, string>;
  error?: string;
  onChange: (operations: OperationForm[]) => void;
  onChargesChange: (charges: ChargeForm[]) => void;
}) {
  const updateRow = (index: number, patch: Partial<OperationForm>): void => {
    onChange(operations.map((operation, i) => {
      if (i !== index) return operation;
      const next = { ...operation, ...patch };
      // includes/financing pertenecen a su operación: se limpian al cambiar de tipo.
      if (patch.type !== undefined && patch.type !== operation.type) {
        if (patch.type === 'rental') next.financing = [];
        else next.includes = [];
      }
      return next;
    }));
  };

  return (
    <Section title="Operaciones financieras">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {operations.map((operation, index) => (
        <div key={index} className="space-y-3 border border-hairline p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <RowField label="Tipo" htmlFor={`pf-fin-${index}-type`} error={errors[`fin${index}-type`]}>
              <Select
                value={operation.type}
                onValueChange={(value) => updateRow(index, { type: value as OperationType })}
              >
                <SelectTrigger id={`pf-fin-${index}-type`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(['sale', 'rental'] as const).map((type) => (
                    <SelectItem key={type} value={type}>{label(`operation.${type}`)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </RowField>
            {operation.type === 'rental' && (
              <RowField label="Periodo" htmlFor={`pf-fin-${index}-period`}>
                <Select
                  value={operation.rental_period || 'month'}
                  onValueChange={(value) => updateRow(index, { rental_period: value })}
                >
                  <SelectTrigger id={`pf-fin-${index}-period`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {RENTAL_PERIODS.map((period) => (
                      <SelectItem key={period} value={period}>{label(`rental_period.${period}`)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </RowField>
            )}
            <RowField label="Precio" htmlFor={`pf-fin-${index}-price`} error={errors[`fin${index}-price`]}>
              <Input
                id={`pf-fin-${index}-price`}
                type="number"
                step="any"
                min={0}
                value={operation.price}
                disabled={operation.price_on_request}
                onChange={(event) => updateRow(index, { price: event.target.value })}
              />
            </RowField>
            <RowField label="Moneda" htmlFor={`pf-fin-${index}-currency`} error={errors[`fin${index}-currency`]}>
              <Input
                id={`pf-fin-${index}-currency`}
                value={operation.currency}
                maxLength={3}
                onChange={(event) => updateRow(index, { currency: event.target.value.toUpperCase() })}
              />
            </RowField>
            <RowField label="Base del precio" htmlFor={`pf-fin-${index}-basis`}>
              <Select
                value={operation.price_basis || 'total'}
                onValueChange={(value) => updateRow(index, { price_basis: value })}
              >
                <SelectTrigger id={`pf-fin-${index}-basis`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRICE_BASES.map((basis) => (
                    <SelectItem key={basis} value={basis}>{label(`price_basis.${basis}`)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </RowField>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={operation.price_on_request}
              onChange={(event) => updateRow(index, {
                price_on_request: event.target.checked,
                // "a consultar": el precio se limpia; la bandera viaja sola.
                ...(event.target.checked ? { price: '' } : {}),
              })}
            />
            Precio a consultar
          </label>
          {operation.type === 'rental' && (
            <fieldset className="space-y-1">
              <legend className="text-xs text-muted-foreground">Incluye</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {RENTAL_INCLUDES.map((item) => (
                  <label key={item} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={operation.includes.includes(item)}
                      onChange={(event) => updateRow(index, {
                        includes: event.target.checked
                          ? [...operation.includes, item]
                          : operation.includes.filter((included) => included !== item),
                      })}
                    />
                    {label(`includes.${item}`)}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {operation.type === 'sale' && (
            <fieldset className="space-y-1">
              <legend className="text-xs text-muted-foreground">Financiamiento</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {SALE_FINANCING.map((item) => (
                  <label key={item} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={operation.financing.includes(item)}
                      onChange={(event) => updateRow(index, {
                        financing: event.target.checked
                          ? [...operation.financing, item]
                          : operation.financing.filter((option) => option !== item),
                      })}
                    />
                    {label(`financing.${item}`)}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <Button
            type="button"
            variant="outline"
            aria-label={`Quitar operación ${index + 1}`}
            onClick={() => onChange(operations.filter((_, i) => i !== index))}
          >
            Quitar
          </Button>
        </div>
      ))}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={operations.length >= 4}
          onClick={() => onChange([...operations, {
            type: 'sale',
            price: '',
            price_on_request: false,
            currency,
            price_basis: 'total',
            rental_period: 'month',
            includes: [],
            financing: [],
            terms: '',
          }])}
        >
          Agregar operación
        </Button>
        {operations.length >= 4 && (
          <p className="text-xs text-muted-foreground">Máximo 4 operaciones.</p>
        )}
      </div>

      <h3 className="text-sm font-medium">Cargos</h3>
      {charges.length === 0 && (
        <p className="text-xs text-muted-foreground">Sin cargos. Agrega cuota de mantenimiento, predial, depósito o comisión.</p>
      )}
      {charges.map((charge, index) => (
        <div key={index} className="space-y-3 border border-hairline p-3">
          <div className="grid gap-3 sm:grid-cols-2">
          <RowField label="Tipo" htmlFor={`pf-charge-${index}-kind`} error={errors[`charge${index}-kind`]}>
            <Select
              value={charge.kind}
              onValueChange={(kind) => onChargesChange(charges.map((c, i) => i === index ? { ...c, kind } : c))}
            >
              <SelectTrigger id={`pf-charge-${index}-kind`}><SelectValue /></SelectTrigger>
              <SelectContent>
                {CHARGE_KINDS.map((kind) => (
                  <SelectItem key={kind} value={kind}>{label(`charge.${kind}`)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </RowField>
          <RowField label="Monto" htmlFor={`pf-charge-${index}-amount`} error={errors[`charge${index}-amount`]}>
            <Input
              id={`pf-charge-${index}-amount`}
              type="number"
              step="any"
              min={0}
              value={charge.amount}
              onChange={(event) => onChargesChange(charges.map((c, i) => i === index ? { ...c, amount: event.target.value } : c))}
            />
          </RowField>
          <RowField label="Moneda" htmlFor={`pf-charge-${index}-currency`} error={errors[`charge${index}-currency`]}>
            <Input
              id={`pf-charge-${index}-currency`}
              value={charge.currency}
              maxLength={3}
              onChange={(event) => onChargesChange(charges.map((c, i) => i === index
                ? { ...c, currency: event.target.value.toUpperCase() } : c))}
            />
          </RowField>
          <RowField label="Periodo" htmlFor={`pf-charge-${index}-period`}>
            <Select
              value={charge.period}
              onValueChange={(period) => onChargesChange(charges.map((c, i) => i === index ? { ...c, period } : c))}
            >
              <SelectTrigger id={`pf-charge-${index}-period`}><SelectValue /></SelectTrigger>
              <SelectContent>
                {CHARGE_PERIODS.map((period) => (
                  <SelectItem key={period} value={period}>{label(`charge_period.${period}`)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </RowField>
          <RowField label="Aplica a" htmlFor={`pf-charge-${index}-operation`}>
            <Select
              value={charge.operation || 'any'}
              onValueChange={(value) => onChargesChange(charges.map((c, i) => i === index
                ? { ...c, operation: value === 'any' ? '' : value } : c))}
            >
              <SelectTrigger id={`pf-charge-${index}-operation`}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Cualquier operación</SelectItem>
                {(['sale', 'rental'] as const).map((type) => (
                  <SelectItem key={type} value={type}>{label(`operation.${type}`)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </RowField>
          </div>
          <Button
            type="button"
            variant="outline"
            aria-label={`Quitar cargo ${index + 1}`}
            onClick={() => onChargesChange(charges.filter((_, i) => i !== index))}
          >
            Quitar
          </Button>
        </div>
      ))}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={charges.length >= 10}
          onClick={() => onChargesChange([...charges, {
            kind: 'maintenance_fee',
            amount: '',
            currency,
            period: 'month',
            operation: '',
          }])}
        >
          Agregar cargo
        </Button>
        {charges.length >= 10 && (
          <p className="text-xs text-muted-foreground">Máximo 10 cargos.</p>
        )}
      </div>
    </Section>
  );
}
