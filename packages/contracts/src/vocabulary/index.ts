import type { VocabularyEntry, VocabularyKey, VocabularyLocale } from './keys.ts';
import type { PropertyKind } from '../property-shape.ts';
import { vocabularyKeys } from './keys.ts';
import { VOCABULARY_LOCALES } from './keys.ts';
import { EN_VOCABULARY } from './en.ts';
import { EN_GB_VOCABULARY } from './en-GB.ts';
import { ES_MX_VOCABULARY } from './es-MX.ts';
import { ES_ES_VOCABULARY } from './es-ES.ts';

export * from './keys.ts';
export { EN_VOCABULARY, EN_GB_VOCABULARY, ES_MX_VOCABULARY, ES_ES_VOCABULARY };

const BASES: Record<VocabularyLocale, Record<VocabularyKey, VocabularyEntry>> = {
  en: EN_VOCABULARY,
  'en-GB': EN_VOCABULARY,
  'es-MX': ES_MX_VOCABULARY,
  'es-ES': ES_MX_VOCABULARY,
};

const DELTAS: Partial<Record<VocabularyLocale, Partial<Record<VocabularyKey, VocabularyEntry>>>> = {
  'en-GB': EN_GB_VOCABULARY,
  'es-ES': ES_ES_VOCABULARY,
};

/** Entry for a key in a locale: its delta entry when present, else the base entry. Throws on an unknown key. */
export function vocabularyEntry(locale: VocabularyLocale, key: VocabularyKey): VocabularyEntry {
  if (!(vocabularyKeys() as readonly string[]).includes(key)) {
    throw new Error(`unknown vocabulary key: ${key}`);
  }
  return DELTAS[locale]?.[key] ?? BASES[locale][key];
}

export function normalizeVocabularyText(text: string): string {
  return text.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

/** Every label, plural and alias a key resolves to across the given locales. */
function resolvedWords(locale: VocabularyLocale, entry: VocabularyEntry): string[] {
  const words = [entry.label, entry.plural ?? '', ...(entry.aliases ?? [])];
  return words.filter((word) => word !== '');
}

/**
 * Free wording → vocabulary keys. Exact match only, against labels, plurals and aliases
 * in every locale. Without `domain`, every key takes part; ordering follows vocabularyKeys().
 */
export function vocabularyLookup(
  text: string,
  options?: { domain?: string; locales?: VocabularyLocale[] },
): VocabularyKey[] {
  const word = normalizeVocabularyText(text);
  if (word === '') return [];
  const locales = options?.locales ?? [...VOCABULARY_LOCALES];
  const matches: VocabularyKey[] = [];
  for (const key of vocabularyKeys()) {
    if (options?.domain !== undefined && key.split('.').slice(0, -1).join('.') !== options.domain) continue;
    if (locales.some((locale) => resolvedWords(locale, vocabularyEntry(locale, key)).some(
      (candidate) => normalizeVocabularyText(candidate) === word,
    ))) {
      matches.push(key);
    }
  }
  return matches;
}

/**
 * `terreno`/`casa` resolve as kind labels; `departamento` only as a unit subtype → unit.
 * A subtype word shared by two kinds infers nothing and is refused.
 */
export function resolvePropertyKind(
  text: string | undefined,
): { kind: PropertyKind } | { error: string } {
  const value = text ?? '';
  const exact = vocabularyLookup(value, { domain: 'kind' });
  const keys = exact.length > 0
    ? exact
    : vocabularyLookup(value).filter((key) => key.startsWith('subtype.'));
  const kinds = [...new Set(keys.map((key) => key.split('.')[1]))];
  if (kinds.length === 0) return { error: `Tipo de propiedad desconocido: "${value}"` };
  if (kinds.length > 1) return { error: `Tipo de propiedad ambiguo: "${value}"` };
  return { kind: kinds[0] as PropertyKind };
}

/** A price cell saying the price is on request maps to the flag, never an invented number. */
export const PRICE_ON_REQUEST = /^(a consultar|consultar|precio a consultar|on request|poa)$/i;

function csvText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function csvNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const parsed = Number(csvText(value));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function csvHasContact(value: unknown): boolean {
  return Array.isArray(value)
    ? value.some(csvHasContact)
    : csvText(value) !== undefined;
}

function csvRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** Per-row refusals the CSV mappers throw; shared by the gate preview and the worker mapper. */
export function csvRowRefusals(
  target: 'lead' | 'property',
  values: Record<string, unknown>,
): string[] {
  if (target === 'lead') {
    const contacts = csvRecord(values.contacts);
    return csvHasContact(contacts?.phone) || csvHasContact(contacts?.email)
      ? []
      : ['sin teléfono ni correo'];
  }

  const refusals: string[] = [];
  if (!csvText(values.name)) refusals.push('Falta el nombre de la propiedad');
  const resolved = resolvePropertyKind(csvText(values.kind));
  if ('error' in resolved) refusals.push(resolved.error);

  const financials = csvRecord(values.financials);
  for (const type of ['sale', 'rental'] as const) {
    const operation = csvRecord(financials?.[type]);
    const priceText = csvText(operation?.price);
    if (csvNumber(operation?.price) === undefined
      && !(priceText && PRICE_ON_REQUEST.test(priceText))) continue;
    const currency = csvText(operation?.currency)?.toUpperCase();
    if (!currency || currency.length !== 3) {
      const label = vocabularyEntry('es-MX', `operation.${type}`).label;
      refusals.push(`La operación ${label} necesita una moneda de 3 letras (por ejemplo MXN)`);
    }
  }
  return refusals;
}
