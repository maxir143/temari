import { z } from 'zod';
import { OperationType, SpecScope } from '../common.ts';
import {
  CANONICAL_PROPERTY_KINDS,
  CHARGE_KINDS,
  CHARGE_PERIODS,
  DELIVERY_DATE_PRECISIONS,
  DELIVERY_FINISHES,
  DELIVERY_STAGES,
  PRICE_BASES,
  PROPERTY_SUBTYPES,
  PROPERTY_USES,
  RENTAL_INCLUDES,
  RENTAL_PERIODS,
  SALE_FINANCING,
  SPEC_CATALOG,
} from '../property-shape.ts';
import type { SpecKey } from '../property-shape.ts';

export const VOCABULARY_LOCALES = ['en', 'en-GB', 'es-MX', 'es-ES'] as const;
export const VocabularyLocale = z.enum(VOCABULARY_LOCALES);
export type VocabularyLocale = z.infer<typeof VocabularyLocale>;

export type VocabularyEntry = { label: string; plural?: string; aliases?: string[] };

// Enum specs of SPEC_CATALOG, filtered at the type level so only their value unions widen the key space.
type EnumSpecKey = {
  [K in keyof typeof SPEC_CATALOG]: (typeof SPEC_CATALOG)[K] extends { type: 'enum' } ? K : never;
}[keyof typeof SPEC_CATALOG];

type KindKeys = `kind.${(typeof CANONICAL_PROPERTY_KINDS)[number]}`;
type UseKeys = `use.${(typeof PROPERTY_USES)[number]}`;
type SubtypeKeys = {
  [K in keyof typeof PROPERTY_SUBTYPES & string]: `subtype.${K}.${(typeof PROPERTY_SUBTYPES)[K][number]}`;
}[keyof typeof PROPERTY_SUBTYPES & string];
type ScopeKeys = `scope.${(typeof SpecScope.options)[number]}`;
type SpecKeys = `spec.${SpecKey}`;
type SpecValueKeys = {
  [K in EnumSpecKey & string]: `spec.${K}.${(typeof SPEC_CATALOG)[K]['values'][number] & string}`;
}[EnumSpecKey & string];
type ChargeKindKeys = `charge.${(typeof CHARGE_KINDS)[number]}`;
type ChargePeriodKeys = `charge_period.${(typeof CHARGE_PERIODS)[number]}`;
type OperationKeys = `operation.${(typeof OperationType.options)[number]}` | 'operation.price_on_request';
type PriceBasisKeys = `price_basis.${(typeof PRICE_BASES)[number]}`;
type RentalPeriodKeys = `rental_period.${(typeof RENTAL_PERIODS)[number]}`;
type IncludesKeys = `includes.${(typeof RENTAL_INCLUDES)[number]}`;
type FinancingKeys = `financing.${(typeof SALE_FINANCING)[number]}`;
type DeliveryStageKeys = `delivery_stage.${(typeof DELIVERY_STAGES)[number]}`;
type DeliveryDatePrecisionKeys = `date_precision.${(typeof DELIVERY_DATE_PRECISIONS)[number]}`;
type FinishKeys = `finish.${(typeof DELIVERY_FINISHES)[number]}`;
type EntityKeys = 'entity.project';

export type VocabularyKey =
  | KindKeys
  | UseKeys
  | SubtypeKeys
  | ScopeKeys
  | SpecKeys
  | SpecValueKeys
  | ChargeKindKeys
  | ChargePeriodKeys
  | OperationKeys
  | PriceBasisKeys
  | RentalPeriodKeys
  | IncludesKeys
  | FinancingKeys
  | DeliveryStageKeys
  | DeliveryDatePrecisionKeys
  | FinishKeys
  | EntityKeys;

const ALL_KEYS = [
  ...CANONICAL_PROPERTY_KINDS.map((kind) => `kind.${kind}`),
  ...PROPERTY_USES.map((use) => `use.${use}`),
  ...Object.entries(PROPERTY_SUBTYPES).flatMap(([kind, subtypes]) =>
    (subtypes as readonly string[]).map((subtype) => `subtype.${kind}.${subtype}` as VocabularyKey)),
  'scope.unit',
  'scope.group',
  ...(Object.keys(SPEC_CATALOG) as SpecKey[]).map((key) => `spec.${key}`),
  ...(Object.entries(SPEC_CATALOG) as [SpecKey, { type: string; values?: readonly string[] }][]).flatMap(
    ([key, entry]) =>
      (entry.type === 'enum' ? (entry.values ?? []).map((value) => `spec.${key}.${value}` as VocabularyKey) : [])),
  ...CHARGE_KINDS.map((kind) => `charge.${kind}`),
  ...CHARGE_PERIODS.map((period) => `charge_period.${period}`),
  ...OperationType.options.map((operation) => `operation.${operation}`),
  'operation.price_on_request',
  ...PRICE_BASES.map((basis) => `price_basis.${basis}`),
  ...RENTAL_PERIODS.map((period) => `rental_period.${period}`),
  ...RENTAL_INCLUDES.map((include) => `includes.${include}`),
  ...SALE_FINANCING.map((financing) => `financing.${financing}`),
  ...DELIVERY_STAGES.map((stage) => `delivery_stage.${stage}`),
  ...DELIVERY_DATE_PRECISIONS.map((precision) => `date_precision.${precision}`),
  ...DELIVERY_FINISHES.map((finish) => `finish.${finish}`),
  'entity.project',
] as VocabularyKey[];

/** Runtime list of every vocabulary key, built from the same catalog consts the `VocabularyKey` type derives from. */
export function vocabularyKeys(): VocabularyKey[] {
  return [...ALL_KEYS];
}
