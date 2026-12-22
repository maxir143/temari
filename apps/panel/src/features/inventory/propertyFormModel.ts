import type { z } from 'zod';
import {
  RENTAL_INCLUDES,
  SALE_FINANCING,
  SPEC_CATALOG,
} from '@temari/contracts';
import { propertyGet, propertyUpsert } from '@temari/contracts';
import type { MediaType } from '@temari/contracts';
import { ApiError } from '../../lib/api';
import { friendlyError } from '../settings/keys';
import type { InventoryNode, InventoryProperty } from './useInventory';

/** Fila del editor de operaciones: números y banderas como texto de formulario. */
export type OperationForm = {
  type: 'sale' | 'rental';
  price: string;
  price_on_request: boolean;
  currency: string;
  price_basis: string;
  rental_period: string;
  includes: (typeof RENTAL_INCLUDES)[number][];
  financing: (typeof SALE_FINANCING)[number][];
  /** Sin editor en el panel: se conserva para no borrarlo al reenviar la sección completa. */
  terms: string;
};

/** Fila del editor de cargos: `operation` '' = aplica a cualquier oferta. */
export type ChargeForm = {
  kind: string;
  amount: string;
  currency: string;
  period: string;
  operation: string;
};

/** Fila del editor de medios: el metadata del host se conserva tal cual al guardar. */
export type MediaForm = {
  type: MediaType;
  url: string;
  text: string;
  metadata?: Record<string, unknown>;
};

export type PropertyFormValues = {
  kind: 'terrain' | 'house' | 'building' | 'unit' | 'development';
  parent_id: string;
  project_id: string;
  use: string;
  subtype: string;
  name: string;
  description: string;
  active: boolean;
  latitude: string;
  longitude: string;
  state: string;
  city: string;
  neighborhood: string;
  address: string;
  address_private: boolean;
  no_delivery: boolean;
  delivery_stage: string;
  delivery_date: string;
  delivery_date_precision: string;
  /** Año tecleado para las precisiones trimestre y año: sobrevive sin fecha completa. */
  delivery_year: string;
  /** Trimestre elegido en captura ('T1'..'T4', '' sin elegir). */
  delivery_quarter: string;
  delivery_finish: string;
  financials: OperationForm[];
  charges: ChargeForm[];
  specs: Record<string, string>;
  specCurrency: string;
  media: MediaForm[];
};

type InheritedSpec = PropertyGet['specs'][number];

/** Qué secciones del guardado son propias y cuáles se muestran heredadas (solo lectura). */
export type PropertyFormMeta = {
  locationInherited: boolean;
  inheritedLocationText: string | null;
  placesInherited: boolean;
  inheritedPlacesText: string | null;
  deliveryInherited: boolean;
  hadOwnDelivery: boolean;
  inheritedSpecs: InheritedSpec[];
};

export const CREATE_META: PropertyFormMeta = {
  locationInherited: false,
  inheritedLocationText: null,
  placesInherited: false,
  inheritedPlacesText: null,
  deliveryInherited: false,
  hadOwnDelivery: false,
  inheritedSpecs: [],
};

/** Mensajes de sección para los safeParse de contratos antes de enviar. */
export const FINANCIALS_SECTION_ERROR
  = 'Revisa las operaciones y cargos: montos entre 0 y 1 000 000 000, moneda de 3 letras y sin repetir tipo y operación.';
export const SPECS_SECTION_ERROR
  = 'Revisa las características: hay valores vacíos, incompletos o fuera de rango.';

export type PropertyUpsertInput = z.input<(typeof propertyUpsert)['input']>;
export type PropertyGet = z.output<(typeof propertyGet)['output']>;

// Sin llave de vocabulario: el vocabulario solo cubre catálogos de propiedad.
const QUARTER_MONTH = { T1: '01', T2: '04', T3: '07', T4: '10' } as const;

/** Fecha almacenada → trimestre de captura ('T1'..'T4', '' sin mes). */
function deliveryQuarterOf(date: string): string {
  const month = Number(date.slice(5, 7));
  return month >= 1 && month <= 12 ? `T${Math.ceil(month / 3)}` : '';
}

/** Año y trimestre de captura → fecha almacenada del primer día del periodo ('' si falta dato). */
export function deliveryDateFromParts(year: string, quarter: string): string {
  if (!/^\d{4}$/.test(year.trim())) return '';
  const month = QUARTER_MONTH[quarter as keyof typeof QUARTER_MONTH];
  return month ? `${year.trim()}-${month}-01` : '';
}

export function flattenProperties(nodes: InventoryNode[]): InventoryProperty[] {
  const out: InventoryProperty[] = [];
  const walk = (node: InventoryNode): void => {
    out.push(node);
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return out;
}

export function emptyFormState(): PropertyFormValues {
  return {
    kind: 'unit',
    parent_id: '',
    project_id: '',
    use: '',
    subtype: '',
    name: '',
    description: '',
    active: false,
    latitude: '',
    longitude: '',
    state: '',
    city: '',
    neighborhood: '',
    address: '',
    // Privada por defecto: una calle compartida por error no se puede retractar.
    address_private: true,
    no_delivery: true,
    delivery_stage: '',
    delivery_date: '',
    delivery_date_precision: '',
    delivery_year: '',
    delivery_quarter: '',
    delivery_finish: '',
    financials: [],
    charges: [],
    specs: {},
    specCurrency: '',
    media: [],
  };
}

export function stateFromProperty(property: PropertyGet, fallbackCurrency: string): { values: PropertyFormValues; meta: PropertyFormMeta } {
  // delivery heredado ⇒ la unidad no tiene entrega propia; location heredada ⇒ no es suya.
  const delivery = property.delivery;
  const ownDelivery = delivery !== null && !delivery.inherited;
  const values: PropertyFormValues = {
    kind: property.kind,
    parent_id: property.parent_id ?? '',
    project_id: property.project_id ?? '',
    use: property.use ?? '',
    subtype: property.subtype ?? '',
    name: property.name,
    description: property.description ?? '',
    active: property.active,
    // location heredada: los campos propios quedan vacíos para capturar los suyos.
    latitude: !property.location_inherited && property.location.latitude !== null
      ? String(property.location.latitude) : '',
    longitude: !property.location_inherited && property.location.longitude !== null
      ? String(property.location.longitude) : '',
    // places heredados: los campos propios quedan vacíos para capturar los suyos.
    state: property.places_inherited ? '' : property.location.state ?? '',
    city: property.places_inherited ? '' : property.location.city ?? '',
    neighborhood: property.places_inherited ? '' : property.location.neighborhood ?? '',
    // location heredada: los campos propios quedan vacíos para capturar los suyos.
    address: property.location_inherited ? '' : property.location.address ?? '',
    address_private: property.location.address_private,
    no_delivery: !ownDelivery,
    delivery_stage: ownDelivery && delivery ? delivery.stage : '',
    delivery_date: ownDelivery && delivery ? delivery.date ?? '' : '',
    // Una fecha guardada sin precisión (anterior a la migración) se muestra como día.
    delivery_date_precision: ownDelivery && delivery
      ? delivery.date_precision ?? (delivery.date ? 'day' : '') : '',
    delivery_year: ownDelivery && delivery ? delivery.date?.slice(0, 4) ?? '' : '',
    delivery_quarter: ownDelivery && delivery ? deliveryQuarterOf(delivery.date ?? '') : '',
    delivery_finish: ownDelivery && delivery ? delivery.finish ?? '' : '',
    charges: [],
    financials: property.financials.operations.map((operation) => ({
      type: operation.type,
      price: operation.price_on_request ? '' : String(operation.price),
      price_on_request: operation.price_on_request,
      currency: operation.currency,
      price_basis: operation.price_basis,
      rental_period: operation.rental_period ?? 'month',
      includes: operation.includes as OperationForm['includes'],
      financing: operation.financing as OperationForm['financing'],
      terms: operation.terms ?? '',
    })),
    specs: {},
    specCurrency: '',
    media: property.media.map((link) => ({
      type: link.type,
      url: link.url,
      text: link.text ?? '',
      ...(link.metadata !== undefined ? { metadata: link.metadata } : {}),
    })),
  };
  values.charges = property.financials.charges.map((charge) => ({
    kind: charge.kind,
    amount: String(charge.amount),
    currency: charge.currency,
    period: charge.period,
    operation: charge.operation ?? '',
  }));
  let specCurrency = fallbackCurrency;
  for (const spec of property.specs) {
    if (spec.inherited) continue;
    const entry = SPEC_CATALOG[spec.key as keyof typeof SPEC_CATALOG];
    if (entry === undefined) continue;
    if (entry.type === 'bool') {
      if (spec.value === true) values.specs[spec.key] = 'true';
    } else {
      values.specs[spec.key] = String(spec.value);
    }
  }
  values.specCurrency = specCurrency;
  const inheritedLocationText = property.location_inherited
    ? [
      property.location.latitude !== null && property.location.longitude !== null
        ? `${property.location.latitude}, ${property.location.longitude}` : null,
      property.location.address,
    ].filter(Boolean).join(' · ') || null
    : null;
  const inheritedPlacesText = property.places_inherited
    ? [
      property.location.state ? `Estado: ${property.location.state}` : null,
      property.location.city ? `Ciudad: ${property.location.city}` : null,
      property.location.neighborhood ? `Colonia: ${property.location.neighborhood}` : null,
    ].filter(Boolean).join(' · ') || null
    : null;
  return {
    values,
    meta: {
      locationInherited: property.location_inherited,
      inheritedLocationText,
      placesInherited: property.places_inherited,
      inheritedPlacesText,
      deliveryInherited: property.delivery !== null && property.delivery.inherited,
      hadOwnDelivery: ownDelivery,
      inheritedSpecs: property.specs.filter((spec) => spec.inherited),
    },
  };
}

/** '' ⇒ ausente (null), texto ⇒ número o NaN (el schema lo rechaza con mensaje). */
function coordNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

type LocationPatch = NonNullable<PropertyUpsertInput['location']>;
type DeliveryPatch = PropertyUpsertInput['delivery'];

function createLocation(values: PropertyFormValues): LocationPatch | undefined {
  const latitude = coordNumber(values.latitude);
  const longitude = coordNumber(values.longitude);
  const state = values.state.trim();
  const city = values.city.trim();
  const neighborhood = values.neighborhood.trim();
  const address = values.address.trim();
  if (latitude === null && longitude === null && !state && !city && !neighborhood && !address) return undefined;
  return {
    ...(latitude !== null || longitude !== null ? { latitude: latitude ?? undefined, longitude: longitude ?? undefined } : {}),
    ...(state ? { state } : {}),
    ...(city ? { city } : {}),
    ...(neighborhood ? { neighborhood } : {}),
    ...(address ? { address } : {}),
    address_private: values.address_private,
  } as LocationPatch;
}

/** Parche de ubicación: solo las llaves que cambiaron (semántica de parche del comando). */
function locationPatch(values: PropertyFormValues, initial: PropertyFormValues, meta: PropertyFormMeta): LocationPatch | undefined {
  const patch: Record<string, unknown> = {};
  const latitude = coordNumber(values.latitude);
  const longitude = coordNumber(values.longitude);
  const latitude0 = coordNumber(initial.latitude);
  const longitude0 = coordNumber(initial.longitude);
  const same = (a: number | null, b: number | null): boolean =>
    (Number.isNaN(a) && Number.isNaN(b)) || a === b;
  if (!same(latitude, latitude0) || !same(longitude, longitude0)) {
    patch.latitude = latitude ?? null;
    patch.longitude = longitude ?? null;
  }
  const state = values.state.trim();
  if (state !== initial.state.trim()) patch.state = state || null;
  const city = values.city.trim();
  if (city !== initial.city.trim()) patch.city = city || null;
  const neighborhood = values.neighborhood.trim();
  if (neighborhood !== initial.neighborhood.trim()) patch.neighborhood = neighborhood || null;
  const address = values.address.trim();
  if (address !== initial.address.trim()) patch.address = address || null;
  if (values.address_private !== initial.address_private) {
    patch.address_private = values.address_private;
  } else if (meta.locationInherited) {
    // la primera ubicación propia lleva la bandera mostrada aunque coincida con la
    // heredada: core conserva la bandera guardada (podría ser pública) si el parche la omite
    const setsOwnLocation = (typeof patch.latitude === 'number' && !Number.isNaN(patch.latitude))
      || (typeof patch.longitude === 'number' && !Number.isNaN(patch.longitude))
      || (typeof patch.address === 'string' && patch.address.length > 0);
    if (setsOwnLocation) patch.address_private = values.address_private;
  }
  return Object.keys(patch).length > 0 ? (patch as LocationPatch) : undefined;
}

type FinancialsSection = NonNullable<PropertyUpsertInput['financials']>;
type ChargeInput = NonNullable<FinancialsSection['charges']>[number];
type SpecInput = NonNullable<PropertyUpsertInput['specs']>[number];

function buildOperations(operations: OperationForm[]): FinancialsSection['operations'] {
  return operations.map((operation) => ({
    type: operation.type,
    // "a consultar": la bandera viaja sola, sin precio.
    ...(operation.price_on_request
      ? { price_on_request: true as const }
      : { price: Number(operation.price) }),
    currency: operation.currency.trim().toUpperCase(),
    price_basis: operation.price_basis === 'per_m2' ? ('per_m2' as const) : ('total' as const),
    ...(operation.type === 'rental'
      ? { rental_period: (operation.rental_period || 'month') as 'month' | 'week' | 'night' }
      : {}),
    ...(operation.type === 'rental' && operation.includes.length > 0 ? { includes: operation.includes } : {}),
    ...(operation.type === 'sale' && operation.financing.length > 0 ? { financing: operation.financing } : {}),
    ...(operation.terms.trim() ? { terms: operation.terms.trim() } : {}),
  }));
}

function buildCharges(charges: ChargeForm[]): ChargeInput[] {
  return charges.map((charge) => ({
    kind: charge.kind as ChargeInput['kind'],
    amount: Number(charge.amount),
    currency: charge.currency.trim().toUpperCase(),
    period: charge.period as ChargeInput['period'],
    ...(charge.operation ? { operation: charge.operation as 'sale' | 'rental' } : {}),
  }));
}

/** La sección completa se reemplaza en el núcleo; sin filas no se envía. Los cargos
 *  siempre viajan con la sección: borrar todos en edición debe enviar `charges: []`. */
function financialsSection(operations: OperationForm[], charges: ChargeForm[]): FinancialsSection | undefined {
  if (operations.length === 0 && charges.length === 0) return undefined;
  return {
    operations: buildOperations(operations),
    charges: buildCharges(charges),
  };
}

function buildSpecs(values: PropertyFormValues): SpecInput[] {
  const scope = values.kind === 'building' || values.kind === 'development' ? 'group' as const : 'unit' as const;
  const out: SpecInput[] = [];
  for (const [key, raw] of Object.entries(values.specs)) {
    const entry = SPEC_CATALOG[key as keyof typeof SPEC_CATALOG];
    if (entry === undefined || raw === '' || !(entry.scopes as readonly string[]).includes(scope)) continue;
    const base = { key: key as keyof typeof SPEC_CATALOG, scope };
    if (entry.type === 'bool') out.push({ ...base, value: true });
    else if (entry.type === 'enum') out.push({ ...base, value: raw });
    else out.push({ ...base, value: Number(raw) });
  }
  return out;
}

function createDelivery(values: PropertyFormValues): NonNullable<DeliveryPatch> {
  return {
    stage: values.delivery_stage,
    ...(values.delivery_date ? { date: values.delivery_date } : {}),
    ...(values.delivery_date && values.delivery_date_precision ? { date_precision: values.delivery_date_precision } : {}),
    ...(values.delivery_finish ? { finish: values.delivery_finish } : {}),
  } as NonNullable<DeliveryPatch>;
}

/** La entrega se reemplaza completa: enviarla sin un subcampo lo limpia en el núcleo. */
function deliveryPatch(values: PropertyFormValues, initial: PropertyFormValues, meta: PropertyFormMeta): DeliveryPatch {
  if (meta.deliveryInherited) return undefined;
  if (values.no_delivery) return meta.hadOwnDelivery ? null : undefined;
  const next = {
    stage: values.delivery_stage,
    date: values.delivery_date,
    date_precision: values.delivery_date ? values.delivery_date_precision : '',
    finish: values.delivery_finish,
  };
  const previous = meta.hadOwnDelivery
    ? {
        stage: initial.delivery_stage,
        date: initial.delivery_date,
        date_precision: initial.delivery_date ? initial.delivery_date_precision : '',
        finish: initial.delivery_finish,
      }
    : { stage: '', date: '', date_precision: '', finish: '' };
  const changed = JSON.stringify(next) !== JSON.stringify(previous);
  if (!changed) return undefined;
  return createDelivery(values);
}

type MediaInput = NonNullable<PropertyUpsertInput['media']>[number];

function buildMediaRow(row: MediaForm): MediaInput {
  const text = row.text.trim();
  return {
    type: row.type,
    url: row.url.trim(),
    ...(text ? { text } : {}),
    ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
  };
}

function buildMedia(media: MediaForm[]): MediaInput[] {
  return media.map(buildMediaRow);
}

export function buildCreateInput(values: PropertyFormValues): PropertyUpsertInput {
  const input: Record<string, unknown> = {
    kind: values.kind,
    parent_id: values.parent_id || undefined,
    project_id: values.project_id || undefined,
    use: values.use || null,
    subtype: values.subtype || null,
    name: values.name.trim(),
    description: values.description.trim() || null,
    active: values.active,
  };
  const location = createLocation(values);
  if (location) input.location = location;
  const media = buildMedia(values.media);
  if (media.length > 0) input.media = media;
  if (!values.no_delivery) input.delivery = createDelivery(values);
  const financials = financialsSection(values.financials, values.charges);
  if (financials) input.financials = financials;
  const specs = buildSpecs(values);
  if (specs.length > 0) input.specs = specs;
  return input as PropertyUpsertInput;
}

export function buildEditInput(
  values: PropertyFormValues,
  initial: PropertyFormValues,
  meta: PropertyFormMeta,
  propertyId: string,
): PropertyUpsertInput {
  const input: Record<string, unknown> = {
    property_id: propertyId,
    // kind y name son obligatorios por contrato; kind es inmutable en el núcleo.
    kind: values.kind,
    name: values.name.trim(),
  };
  if ((values.use || '') !== (initial.use || '')) input.use = values.use || null;
  if (values.subtype !== initial.subtype) input.subtype = values.subtype || null;
  if (values.description.trim() !== initial.description.trim()) {
    input.description = values.description.trim() || null;
  }
  if (values.active !== initial.active) input.active = values.active;
  if (values.project_id !== initial.project_id) input.project_id = values.project_id || null;
  const location = locationPatch(values, initial, meta);
  if (location) input.location = location;
  const delivery = deliveryPatch(values, initial, meta);
  if (delivery !== undefined) input.delivery = delivery; // null limpia la entrega
  // Medios: la lista completa se reemplaza; se envía solo si cambió ([] la limpia).
  const media = buildMedia(values.media);
  const mediaChanged = JSON.stringify(media) !== JSON.stringify(buildMedia(initial.media));
  if (mediaChanged) input.media = media;
  // Secciones completas: se envían solo si cambiaron; enviar `{operations: []}` o `[]` limpia el conjunto.
  const financials = financialsSection(values.financials, values.charges);
  if (JSON.stringify(financials ?? null)
    !== JSON.stringify(financialsSection(initial.financials, initial.charges) ?? null)) {
    input.financials = financials ?? { operations: [], charges: [] };
  }
  const specs = buildSpecs(values);
  if (JSON.stringify(specs) !== JSON.stringify(buildSpecs(initial))) input.specs = specs;
  return input as PropertyUpsertInput;
}

/**
 * Validación cliente en español sobre las reglas que el usuario ve; el gate
 * final es propertyUpsert.input.safeParse antes de enviar.
 */
export function validateForm(
  values: PropertyFormValues,
  initial: PropertyFormValues,
  meta: PropertyFormMeta,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!values.name.trim()) errors.name = 'Escribe un nombre.';
  const latitude = coordNumber(values.latitude);
  const longitude = coordNumber(values.longitude);
  if ((latitude === null) !== (longitude === null) || Number.isNaN(latitude) || Number.isNaN(longitude)) {
    errors.latitude = 'Captura latitud y longitud juntas, en grados decimales.';
    errors.longitude = errors.latitude;
  }
  if (!values.no_delivery && !meta.deliveryInherited) {
    if (!values.delivery_stage) errors.delivery_stage = 'Elige la etapa de entrega.';
    if (!values.delivery_date && values.delivery_date_precision) {
      errors.delivery_date_precision = 'La precisión de fecha requiere una fecha.';
    }
  }
  values.financials.forEach((operation, index) => {
    if (!operation.price_on_request) {
      const price = operation.price.trim() === '' ? Number.NaN : Number(operation.price);
      if (Number.isNaN(price) || price < 0 || price > 1_000_000_000) {
        errors[`fin${index}-price`] = 'Captura el precio como número (0 a 1 000 000 000).';
      }
    }
    if (!/^[A-Za-z]{3}$/.test(operation.currency.trim())) {
      errors[`fin${index}-currency`] = 'La moneda debe ser de 3 letras, p. ej. MXN.';
    }
  });
  // Única por tipo y periodo de renta: la misma regla del contrato (renta sin periodo cuenta como mensual).
  const seenOperations = new Set<string>();
  values.financials.forEach((operation, index) => {
    const id = operation.type === 'rental' ? `rental/${operation.rental_period || 'month'}` : operation.type;
    if (seenOperations.has(id)) errors[`fin${index}-type`] = 'Ya hay una operación igual: solo una por tipo y periodo.';
    seenOperations.add(id);
  });
  values.charges.forEach((charge, index) => {
    const amount = charge.amount.trim() === '' ? Number.NaN : Number(charge.amount);
    if (Number.isNaN(amount) || amount < 0 || amount > 1_000_000_000) {
      errors[`charge${index}-amount`] = 'Captura el monto como número (0 a 1 000 000 000).';
    }
    if (!/^[A-Za-z]{3}$/.test(charge.currency.trim())) {
      errors[`charge${index}-currency`] = 'La moneda debe ser de 3 letras, p. ej. MXN.';
    }
  });
  // Único por tipo y operación atada ('' = cualquier oferta), la misma regla del contrato.
  const seenCharges = new Set<string>();
  values.charges.forEach((charge, index) => {
    const id = `${charge.kind}/${charge.operation || 'any'}`;
    if (seenCharges.has(id)) errors[`charge${index}-kind`] = 'Ya hay un cargo igual: solo uno por tipo y operación.';
    seenCharges.add(id);
  });
  return errors;
}

const ISSUE_MESSAGES: Record<string, string> = {
  name: 'Revisa el nombre (1 a 200 caracteres).',
  description: 'La descripción no puede pasar de 10 000 caracteres.',
  subtype: 'El subtipo no es válido para este tipo.',
  use: 'El uso no es válido.',
  active: 'La opción Activa no es válida.',
  parent_id: 'La propiedad padre no es válida para este tipo.',
  project_id: 'El proyecto no es válido.',
  latitude: 'Captura latitud y longitud juntas, en grados decimales.',
  longitude: 'Captura latitud y longitud juntas, en grados decimales.',
  state: 'El estado puede tener hasta 120 caracteres.',
  city: 'La ciudad puede tener hasta 120 caracteres.',
  neighborhood: 'La colonia puede tener hasta 120 caracteres.',
  address: 'Máximo 500 caracteres.',
  media: 'Revisa los enlaces: máximo 50, sin URLs repetidas.',
  url: 'La URL debe ser https y tener hasta 2000 caracteres.',
  text: 'El texto del enlace no puede pasar de 4000 caracteres.',
  address_private: 'La opción Dirección privada no es válida.',
  stage: 'Elige la etapa de entrega.',
  date: 'La fecha debe tener formato AAAA-MM-DD.',
  date_precision: 'La precisión de fecha requiere una fecha.',
  finish: 'El acabado no es válido.',
  kind: 'Elige el tipo de cargo.',
  amount: 'Captura el monto como número (0 a 1 000 000 000).',
  period: 'Elige el periodo del cargo.',
};

/** Primer error de medios del schema de contrato, en español, y la fila que nombra. */
export function mediaFailureMessage(
  error: z.ZodError,
  media: readonly MediaInput[] | undefined,
): { message: string; row: number | null } | null {
  const issue = error.issues.find((item) => item.path[0] === 'media');
  if (!issue) return null;
  const [, index, field] = issue.path;
  if (typeof index === 'number') {
    const number = index + 1;
    if (field === 'url') return { message: `Enlace ${number}: la URL debe ser https y tener hasta 2000 caracteres.`, row: index };
    if (field === 'text') return { message: `Enlace ${number}: el texto no puede pasar de 4000 caracteres.`, row: index };
    if (field === 'type') return { message: `Enlace ${number}: elige el tipo de enlace.`, row: index };
    if (field === 'metadata') return { message: `Enlace ${number}: los metadatos del enlace no son válidos.`, row: index };
    return { message: `Revisa el enlace ${number}.`, row: index };
  }
  if (issue.code === 'too_big') return { message: 'Máximo 50 enlaces por propiedad.', row: null };
  if (issue.code === 'custom') {
    const seen = new Set<string>();
    let row: number | null = null;
    for (const [i, link] of (media ?? []).entries()) {
      if (seen.has(link.url)) {
        row = i;
        break;
      }
      seen.add(link.url);
    }
    return { message: 'No repitas la misma URL en dos enlaces.', row };
  }
  return { message: 'Revisa los enlaces: cada uno necesita tipo y URL https; máximo 50.', row: null };
}

/** Issues del schema zod → mensajes de campo en español. */
export function issueMessages(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[issue.path.length - 1] ?? '');
    out[key] = ISSUE_MESSAGES[key] ?? 'Revisa este campo.';
  }
  return out;
}

/** Mensajes específicos para los códigos del núcleo; el resto cae a friendlyError. */
export function saveErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reason === 'invalid_parent') return 'La propiedad padre no es válida para este tipo.';
    if (error.reason === 'invalid_project_member') return 'Este tipo de propiedad no puede pertenecer a un proyecto.';
    if (error.reason === 'project_not_found') return 'El proyecto elegido ya no existe. Elige otro.';
    if (error.reason === 'kind_is_immutable') return 'El tipo de propiedad no se puede cambiar.';
    if (error.reason === 'charge_operation_missing') return 'Un cargo atado a venta o renta necesita esa operación en la propiedad.';
    if (error.code === 'not_found') return 'Esta propiedad ya no existe.';
  }
  return friendlyError(error, 'No pudimos guardar la propiedad. Inténtalo de nuevo.');
}
