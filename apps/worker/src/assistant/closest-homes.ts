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

/**
 * The search an input with no filter (only `limit`) runs first: the lead's saved qualification, the account
 * currency and residential homes when nothing else names a kind. Null when the input has any filter.
 */
export function openSearch(
  input: SearchInput,
  options: { qualification?: Qualification; currency?: string | undefined },
): SearchInput | null {
  if (Object.entries(input).some(([key, value]) => key !== 'limit' && value !== undefined)) return null;
  const search = completed(input, options.qualification ?? {});
  if (search.currency === undefined && options.currency !== undefined) search.currency = options.currency;
  if (options.qualification?.use !== undefined) search.use = options.qualification.use;
  else if (search.kind === undefined && search.subtype === undefined) search.use = 'residential';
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
