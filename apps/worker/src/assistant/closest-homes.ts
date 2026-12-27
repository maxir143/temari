import type { propertySearch, qualificationFields } from '@temari/contracts';
import type { z } from 'zod';

export type SearchInput = z.output<typeof propertySearch.input>;
export type Qualification = z.output<typeof qualificationFields>;
type Field = Exclude<keyof SearchInput, 'limit'>;

export type Differs = 'bedrooms' | 'price' | 'location';

export type RelaxedSearch = { differs: Differs[]; input: SearchInput };

/** Each relaxed search asks for this many; duplicates drop out before CLOSEST_KEEP. */
const CLOSEST_LIMIT = 10;
const CLOSEST_KEEP = 3;
export const CLOSEST_NOTE = 'Viviendas reales del inventario que puedes nombrar ya, diciendo en qué difieren; la búsqueda ya se amplió, no hace falta pedir permiso para ampliarla.';
/** A price_max near the asked one still counts as close: 30% above it. */
const PRICE_SLACK = 1.3;
const CURRENCY_BY_COUNTRY: Record<string, string> = { ES: 'EUR', MX: 'MXN' };

/** The account's currency from its country; undefined for a country without one. */
export function currencyOfCountry(country: string): string | undefined {
  return CURRENCY_BY_COUNTRY[country];
}

/** The first CLOSEST_KEEP homes whose name, place and prices differ from the ones before. */
export function nearestHomes(items: unknown[]): unknown[] {
  const seen = new Set<string>();
  const distinct = items.filter((item) => {
    const home = item as { name?: unknown; place?: unknown; operations?: Array<{ price?: unknown }> };
    const key = JSON.stringify([home.name, home.place, home.operations?.map((operation) => operation.price)]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return distinct.slice(0, CLOSEST_KEEP);
}

function fill<K extends Field>(base: SearchInput, field: K, value: SearchInput[K]): void {
  if (base[field] === undefined && value !== undefined) base[field] = value;
}

/** The input with what the lead already told us filling its gaps; the input always wins. */
function completed(input: SearchInput, qualification: Qualification): SearchInput {
  const base: SearchInput = { ...input };
  const kind = input.kind ?? qualification.kind;
  fill(base, 'operation', qualification.operation);
  fill(base, 'kind', qualification.kind);
  if (kind === undefined || kind === qualification.kind) fill(base, 'subtype', qualification.subtype);
  fill(base, 'price_max', qualification.budget_max);
  fill(base, 'currency', qualification.currency);
  return base;
}

/** Filters that already name a place or a currency: an open search adds nothing to them. */
const PLACE_FILTERS: ReadonlyArray<keyof SearchInput> = ['locations', 'name', 'project_id', 'currency'];

/** An empty input needs the account's main use only when the lead's saved qualification names no use, kind or subtype. */
export function needsMainUse(input: SearchInput, qualification: Qualification): boolean {
  const empty = (Object.keys(input) as Array<keyof SearchInput>)
    .every((key) => key === 'limit' || input[key] === undefined);
  return empty && qualification.use === undefined && qualification.kind === undefined
    && qualification.subtype === undefined;
}

/**
 * The search run first for an empty input (only `limit`): the lead's saved qualification, the account
 * currency and the account's main use (`mainUse`) when nothing else names a kind. An input with only an
 * operation or kind keeps its filters and gets the currency only: a filter with no place says nothing about
 * the country, the currency does. Null for a place or currency filter, and when no currency is known for other filters.
 */
export function openSearch(
  input: SearchInput,
  options: { qualification?: Qualification; currency?: string | undefined; mainUse?: SearchInput['use'] | null },
): SearchInput | null {
  const filters = (Object.keys(input) as Array<keyof SearchInput>)
    .filter((key) => key !== 'limit' && input[key] !== undefined);
  if (filters.some((key) => PLACE_FILTERS.includes(key))) return null;
  if (filters.length > 0) {
    const currency = options.qualification?.currency ?? options.currency;
    return currency === undefined ? null : { ...input, currency };
  }
  const search = completed(input, options.qualification ?? {});
  if (search.currency === undefined && options.currency !== undefined) search.currency = options.currency;
  if (options.qualification?.use !== undefined) search.use = options.qualification.use;
  else if (search.kind === undefined && search.subtype === undefined && options.mainUse) search.use = options.mainUse;
  return search;
}

/**
 * Searches that drop or widen filters of an empty search, in the order to try them.
 * `currency` is the account currency, used by the location step when neither the input nor the lead gives one.
 */
export function relaxedSearches(
  input: SearchInput,
  options: { qualification?: Qualification; currency?: string | undefined },
): RelaxedSearch[] {
  if (input.name !== undefined) return [];
  const base = completed(input, options.qualification ?? {});
  const searches: RelaxedSearch[] = [];
  const search = (drop: Field[], set: Partial<SearchInput> = {}): SearchInput => {
    const copy: SearchInput = { ...base, ...set, limit: CLOSEST_LIMIT };
    for (const field of drop) delete copy[field];
    return copy;
  };
  const widened = (): Partial<SearchInput> => (
    base.price_max === undefined ? {} : { price_max: base.price_max * PRICE_SLACK }
  );

  if (base.bedrooms_min !== undefined) {
    searches.push({ differs: ['bedrooms'], input: search(['bedrooms_min']) });
  }
  if (base.price_max !== undefined && base.operation !== undefined) {
    searches.push({ differs: ['price'], input: search(['price_min'], widened()) });
  }
  // Without an operation, a search that drops the place or widens the price would mix rents and sales.
  const currency = base.currency ?? options.currency;
  const placeScope = base.operation !== undefined && (base.kind !== undefined || base.subtype !== undefined);
  if (base.locations !== undefined && placeScope && currency !== undefined) {
    searches.push({ differs: ['location'], input: search(['locations'], { currency }) });
  }
  if (base.bedrooms_min !== undefined && base.price_max !== undefined && base.operation !== undefined) {
    searches.push({ differs: ['bedrooms', 'price'], input: search(['bedrooms_min', 'price_min'], widened()) });
  }
  if (base.locations !== undefined && (base.bedrooms_min !== undefined || base.price_max !== undefined)
    && placeScope && currency !== undefined) {
    const differs: Differs[] = ['location'];
    if (base.bedrooms_min !== undefined) differs.push('bedrooms');
    if (base.price_max !== undefined) differs.push('price');
    searches.push({ differs, input: search(['locations', 'bedrooms_min', 'price_min'], { ...widened(), currency }) });
  }
  return searches;
}
