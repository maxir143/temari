import {
  deliveryDateLabel, localeForCountry, propertyBrief,
} from '@temari/contracts';
import type { DeliveryDatePrecision, VocabularyLocale } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { accounts } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { loadProperty } from '../inventory/property.ts';
import { loadVocabulary } from '../vocabulary/index.ts';
import type { Tx } from '../pipeline.ts';
import { containerRollup } from './property.ts';
import type { QueryHandler } from './pipeline.ts';

/**
 * Label function from the account's vocabulary in the account's locale. Every
 * catalog key has a base entry, so the fallback only fires when the base
 * dictionary drifts. A `fallback` value (the raw enum value) takes precedence
 * over the key itself. A `country` (a run's market) wins over the account's.
 */
export async function loadLabels(
  tx: Tx, accountId: string, country?: string,
): Promise<{ label: (key: string, fallback?: string) => string; locale: VocabularyLocale }> {
  const [account] = await tx.select({ country: accounts.country })
    .from(accounts).where(eq(accounts.id, accountId)).limit(1);
  const locale = localeForCountry(country ?? account?.country ?? 'MX');
  const { entries } = await loadVocabulary(tx, accountId, locale);
  const labels = new Map(entries.map((entry) => [entry.key, entry.label]));
  return { label: (key: string, fallback?: string): string => labels.get(key) ?? fallback ?? key, locale };
}

export const propertyBriefHandler: QueryHandler = async (tx, input, ctx) => {
  const parsed = propertyBrief.input.parse(input);
  const found = await loadProperty(tx, ctx.accountId!, parsed.property_id, ctx.inventoryScope);
  // The lead-facing assistant reads active inventory only (docs/domains/assistant.md).
  if (!found || !found.row.active) throw new CommandError('not_found', 'property_not_found');
  const { label, locale } = await loadLabels(tx, ctx.accountId!, ctx.country);
  const { row } = found;
  const rollup = await containerRollup(tx, ctx.accountId!, row, ctx.inventoryScope);
  const delivery = found.delivery.stage === null ? null : {
    stage: found.delivery.stage,
    stage_label: label(`delivery_stage.${found.delivery.stage}`),
    date: found.delivery.date,
    date_precision: found.delivery.date_precision,
    date_label: found.delivery.date && found.delivery.date_precision
      ? deliveryDateLabel(found.delivery.date, found.delivery.date_precision as DeliveryDatePrecision, locale)
      : null,
    finish: found.delivery.finish,
    finish_label: found.delivery.finish ? label(`finish.${found.delivery.finish}`) : null,
  };
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    kind_label: label(`kind.${row.kind}`),
    subtype: row.subtype,
    subtype_label: row.subtype ? label(`subtype.${row.kind}.${row.subtype}`) : null,
    use: row.use,
    use_label: row.use ? label(`use.${row.use}`) : null,
    description: row.description,
    // Code guard: a private address travels as no address at all, and no
    // coordinates ever leave core (docs/domains/properties.md).
    address: found.location.address_private ? null : found.location.address,
    place: {
      state: found.places.state,
      city: found.places.city,
      neighborhood: found.places.neighborhood,
    },
    delivery,
    operations: found.operations.map((operation) => ({
      type: operation.type,
      type_label: label(`operation.${operation.type}`),
      price: operation.price_on_request ? null : operation.price,
      price_on_request: operation.price_on_request,
      price_label: operation.price_on_request ? label('operation.price_on_request') : null,
      currency: operation.currency,
      price_basis: operation.price_basis,
      rental_period: operation.rental_period,
      rental_period_label: operation.rental_period
        ? label(`rental_period.${operation.rental_period}`)
        : null,
      includes: operation.includes.map((item) => label(`includes.${item}`, item)),
      financing: operation.financing.map((item) => label(`financing.${item}`, item)),
      terms: operation.terms,
    })),
    charges: found.charges.map((charge) => ({
      kind: charge.kind,
      kind_label: label(`charge.${charge.kind}`),
      amount: charge.amount,
      currency: charge.currency,
      period: charge.period,
      period_label: label(`charge_period.${charge.period}`),
      operation: charge.operation,
    })),
    specs: found.specs.map((spec) => ({
      key: spec.key,
      label: label(`spec.${spec.key}`),
      value: typeof spec.value === 'string'
        ? label(`spec.${spec.key}.${spec.value}`, spec.value)
        : spec.value,
      unit: spec.unit,
      inherited: spec.inherited,
    })),
    media: row.media.slice(0, 10).map((link) => ({
      type: link.type,
      url: link.url,
      ...(link.text === undefined ? {} : { text: link.text }),
    })),
    rollup,
  };
};
