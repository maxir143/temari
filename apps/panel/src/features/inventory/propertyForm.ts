import type { z } from 'zod';
import {
  RENTAL_INCLUDES,
  SALE_FINANCING,
  SPEC_CATALOG,
  type PropertyStatus,
} from '@temari/contracts';
import { propertyGet, propertyUpsert } from '@temari/contracts';
import { ApiError } from '../../lib/api';
import { friendlyError } from '../settings/keys';
import type { InventoryNode, InventoryProperty } from './useInventory';

/** Fila del editor de operaciones: números y banderas como texto de formulario. */
export type OperationForm = {
  type: 'sale' | 'rental';
  price: string;
  currency: string;
  price_basis: string;
  rental_period: string;
  includes: (typeof RENTAL_INCLUDES)[number][];
  financing: (typeof SALE_FINANCING)[number][];
  /** Sin editor en el panel: se conserva para no borrarlo al reenviar la sección completa. */
  terms: string;
};

export type PropertyFormValues = {
  kind: 'terrain' | 'house' | 'building' | 'unit' | 'development';
  parent_id: string;
  project_id: string;
  use: string;
  subtype: string;
  name: string;
  description: string;
  status: PropertyStatus;
  latitude: string;
  longitude: string;
  precision: string;
  address_public: string;
  address_private: string;
  reveal_private_address: boolean;
  floor: string;
  tower: string;
  no_delivery: boolean;
  delivery_stage: string;
  delivery_date: string;
  delivery_date_precision: string;
  delivery_finish: string;
  financials: OperationForm[];
  specs: Record<string, string>;
  specPeriods: Record<string, string>;
  /** Moneda propia de cada característica de dinero; `specCurrency` es solo el valor por defecto. */
  specCurrencies: Record<string, string>;
  specCurrency: string;
};

type InheritedSpec = PropertyGet['specs'][number];

/** Qué secciones del guardado son propias y cuáles se muestran heredadas (solo lectura). */
export type PropertyFormMeta = {
  locationInherited: boolean;
  inheritedLocationText: string | null;
  deliveryInherited: boolean;
  hadOwnDelivery: boolean;
  inheritedSpecs: InheritedSpec[];
};

export const CREATE_META: PropertyFormMeta = {
  locationInherited: false,
  inheritedLocationText: null,
  deliveryInherited: false,
  hadOwnDelivery: false,
  inheritedSpecs: [],
};

/** Mensajes de sección para los safeParse de contratos antes de enviar. */
export const FINANCIALS_SECTION_ERROR
  = 'Revisa las operaciones: precio entre 0 y 1 000 000 000, moneda de 3 letras y sin repetir tipo y periodo.';
export const SPECS_SECTION_ERROR
  = 'Revisa las características: hay valores vacíos, incompletos o fuera de rango.';

export type PropertyUpsertInput = z.input<(typeof propertyUpsert)['input']>;
export type PropertyGet = z.output<(typeof propertyGet)['output']>;

// Etiquetas de estado en duro, como en InventoryTree: el vocabulario cubre las
// llaves de propiedad, no el ciclo de vida del CRM.
export const propertyStatusLabels: Record<PropertyStatus, string> = {
  draft: 'Borrador',
  available: 'Disponible',
  reserved: 'Reservada',
  closed: 'Cerrada',
};

// Sin llave de vocabulario: el vocabulario solo cubre catálogos de propiedad.
export const deliveryDatePrecisionLabels: Record<'day' | 'quarter', string> = {
  day: 'Día',
  quarter: 'Trimestre',
};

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
    status: 'draft',
    latitude: '',
    longitude: '',
    precision: '',
    address_public: '',
    address_private: '',
    reveal_private_address: false,
    floor: '',
    tower: '',
    no_delivery: true,
    delivery_stage: '',
    delivery_date: '',
    delivery_date_precision: '',
    delivery_finish: '',
    financials: [],
    specs: {},
    specPeriods: {},
    specCurrencies: {},
    specCurrency: '',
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
    status: property.status,
    // location heredada: los campos propios quedan vacíos para capturar los suyos.
    latitude: !property.location_inherited && property.location.latitude !== null
      ? String(property.location.latitude) : '',
    longitude: !property.location_inherited && property.location.longitude !== null
      ? String(property.location.longitude) : '',
    precision: property.location_inherited ? '' : property.location.precision ?? '',
    address_public: property.location_inherited ? '' : property.location.address_public ?? '',
    address_private: property.location_inherited ? '' : property.location.address_private ?? '',
    reveal_private_address: property.location_inherited ? false : property.location.reveal_private_address,
    floor: property.placement.floor === null ? '' : String(property.placement.floor),
    tower: property.placement.tower ?? '',
    no_delivery: !ownDelivery,
    delivery_stage: ownDelivery && delivery ? delivery.stage : '',
    delivery_date: ownDelivery && delivery ? delivery.date ?? '' : '',
    delivery_date_precision: ownDelivery && delivery ? delivery.date_precision ?? '' : '',
    delivery_finish: ownDelivery && delivery ? delivery.finish ?? '' : '',
    financials: property.financials.operations.map((operation) => ({
      type: operation.type,
      price: String(operation.price),
      currency: operation.currency,
      price_basis: operation.price_basis,
      rental_period: operation.rental_period ?? 'month',
      includes: operation.includes as OperationForm['includes'],
      financing: operation.financing as OperationForm['financing'],
      terms: operation.terms ?? '',
    })),
    specs: {},
    specPeriods: {},
    specCurrencies: {},
    specCurrency: '',
  };
  let specCurrency = fallbackCurrency;
  for (const spec of property.specs) {
    if (spec.inherited) continue;
    const entry = SPEC_CATALOG[spec.key as keyof typeof SPEC_CATALOG];
    if (entry === undefined) continue;
    if (entry.type === 'bool') {
      if (spec.value === true) values.specs[spec.key] = 'true';
    } else {
      values.specs[spec.key] = String(spec.value);
      if (entry.type === 'money' && spec.unit && /^[A-Za-z]{3}\//.test(spec.unit)) {
        specCurrency = spec.unit.slice(0, 3).toUpperCase();
        values.specCurrencies[spec.key] = specCurrency;
        values.specPeriods[spec.key] = spec.unit.endsWith('/year') ? 'year' : 'month';
      }
    }
  }
  values.specCurrency = specCurrency;
  const inheritedLocationText = property.location_inherited
    ? [
      property.location.latitude !== null && property.location.longitude !== null
        ? `${property.location.latitude}, ${property.location.longitude}` : null,
      property.location.address_public,
    ].filter(Boolean).join(' · ') || null
    : null;
  return {
    values,
    meta: {
      locationInherited: property.location_inherited,
      inheritedLocationText,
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
type PlacementPatch = NonNullable<PropertyUpsertInput['placement']>;
type DeliveryPatch = PropertyUpsertInput['delivery'];

function createLocation(values: PropertyFormValues): LocationPatch | undefined {
  const latitude = coordNumber(values.latitude);
  const longitude = coordNumber(values.longitude);
  const addressPublic = values.address_public.trim();
  const addressPrivate = values.address_private.trim();
  if (latitude === null && longitude === null && !values.precision && !addressPublic && !addressPrivate
    && !values.reveal_private_address) {
    return undefined;
  }
  return {
    ...(latitude !== null || longitude !== null ? { latitude: latitude ?? undefined, longitude: longitude ?? undefined } : {}),
    ...(values.precision ? { precision: values.precision } : {}),
    ...(addressPublic ? { address_public: addressPublic } : {}),
    ...(addressPrivate ? { address_private: addressPrivate } : {}),
    ...(values.reveal_private_address ? { reveal_private_address: true } : {}),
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
  // Vaciar la precisión sin borrar coordenadas no es posible por contrato; la
  // validación lo bloquea. Con coordenadas borradas el núcleo la limpia solo.
  if (values.precision !== (initial.precision || '') && values.precision) patch.precision = values.precision;
  const addressPublic = values.address_public.trim();
  if (addressPublic !== initial.address_public.trim()) patch.address_public = addressPublic || null;
  const addressPrivate = values.address_private.trim();
  if (addressPrivate !== initial.address_private.trim()) patch.address_private = addressPrivate || null;
  if (values.reveal_private_address !== initial.reveal_private_address) {
    patch.reveal_private_address = values.reveal_private_address;
  }
  return Object.keys(patch).length > 0 ? (patch as LocationPatch) : undefined;
}

function createPlacement(values: PropertyFormValues): PlacementPatch | undefined {
  if (values.kind !== 'unit') return undefined;
  const floor = values.floor.trim() === '' ? undefined : Number(values.floor);
  const tower = values.tower.trim();
  if (floor === undefined && tower === '') return undefined;
  return {
    ...(floor !== undefined ? { floor } : {}),
    ...(tower ? { tower } : {}),
  } as PlacementPatch;
}

function placementPatch(values: PropertyFormValues, initial: PropertyFormValues): PlacementPatch | undefined {
  if (values.kind !== 'unit') return undefined;
  const patch: Record<string, unknown> = {};
  const floor = values.floor.trim() === '' ? null : Number(values.floor);
  const floor0 = initial.floor.trim() === '' ? null : Number(initial.floor);
  if (floor !== floor0 && !(Number.isNaN(floor) && Number.isNaN(floor0))) {
    patch.floor = floor; // null borra el piso capturado
  }
  const tower = values.tower.trim();
  if (tower !== initial.tower.trim()) patch.tower = tower || null;
  return Object.keys(patch).length > 0 ? (patch as PlacementPatch) : undefined;
}

type FinancialsSection = NonNullable<PropertyUpsertInput['financials']>;
type SpecInput = NonNullable<PropertyUpsertInput['specs']>[number];

function buildOperations(operations: OperationForm[]): FinancialsSection['operations'] {
  return operations.map((operation) => ({
    type: operation.type,
    price: Number(operation.price),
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

/** La sección completa se reemplaza en el núcleo; sin filas no se envía. */
function financialsSection(operations: OperationForm[]): FinancialsSection | undefined {
  if (operations.length === 0) return undefined;
  return { operations: buildOperations(operations) };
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
    else if (entry.type === 'money') {
      const period = values.specPeriods[key] === 'year' ? 'year' : 'month';
      const currency = values.specCurrencies[key] || values.specCurrency;
      out.push({ ...base, value: Number(raw), unit: `${currency}/${period}` });
    } else out.push({ ...base, value: Number(raw) });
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

export function buildCreateInput(values: PropertyFormValues): PropertyUpsertInput {
  const input: Record<string, unknown> = {
    external: { source: 'manual', external_id: crypto.randomUUID() },
    kind: values.kind,
    parent_id: values.parent_id || undefined,
    project_id: values.project_id || undefined,
    use: values.use || null,
    subtype: values.subtype || null,
    name: values.name.trim(),
    description: values.description.trim() || null,
    status: values.status,
  };
  const location = createLocation(values);
  if (location) input.location = location;
  const placement = createPlacement(values);
  if (placement) input.placement = placement;
  if (!values.no_delivery) input.delivery = createDelivery(values);
  const financials = financialsSection(values.financials);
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
  if (values.status !== initial.status) input.status = values.status;
  if (values.project_id !== initial.project_id) input.project_id = values.project_id || null;
  const location = locationPatch(values, initial, meta);
  if (location) input.location = location;
  const placement = placementPatch(values, initial);
  if (placement) input.placement = placement;
  const delivery = deliveryPatch(values, initial, meta);
  if (delivery !== undefined) input.delivery = delivery; // null limpia la entrega
  // Secciones completas: se envían solo si cambiaron; enviar `{operations: []}` o `[]` limpia el conjunto.
  const financials = financialsSection(values.financials);
  if (JSON.stringify(financials ?? null) !== JSON.stringify(financialsSection(initial.financials) ?? null)) {
    input.financials = financials ?? { operations: [] };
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
  const coords = latitude !== null && longitude !== null && !Number.isNaN(latitude) && !Number.isNaN(longitude);
  if (!coords && values.precision) errors.precision = 'La precisión requiere coordenadas.';
  if (coords && !values.precision && (initial.precision || '') && !meta.locationInherited) {
    errors.precision = 'Para quitar la precisión, borra las coordenadas.';
  }
  if (values.reveal_private_address && !values.address_private.trim()) {
    errors.reveal_private_address = 'Escribe primero la dirección privada para poder compartirla.';
  }
  if (values.kind === 'unit' && values.floor.trim() !== '') {
    const floor = Number(values.floor);
    if (!Number.isInteger(floor) || floor < -10 || floor > 300) {
      errors.floor = 'El piso debe ser un número entero entre −10 y 300.';
    }
  }
  if (!values.no_delivery && !meta.deliveryInherited) {
    if (!values.delivery_stage) errors.delivery_stage = 'Elige la etapa de entrega.';
    if (!values.delivery_date && values.delivery_date_precision) {
      errors.delivery_date_precision = 'La precisión de fecha requiere una fecha.';
    }
  }
  values.financials.forEach((operation, index) => {
    const price = operation.price.trim() === '' ? Number.NaN : Number(operation.price);
    if (Number.isNaN(price) || price < 0) {
      errors[`fin${index}-price`] = 'Captura el precio como número (0 a 1 000 000 000).';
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
  return errors;
}

const ISSUE_MESSAGES: Record<string, string> = {
  name: 'Revisa el nombre (1 a 200 caracteres).',
  description: 'La descripción no puede pasar de 10 000 caracteres.',
  subtype: 'El subtipo no es válido para este tipo.',
  use: 'El uso no es válido.',
  status: 'El estado no es válido.',
  parent_id: 'La propiedad padre no es válida para este tipo.',
  project_id: 'El proyecto no es válido.',
  latitude: 'Captura latitud y longitud juntas, en grados decimales.',
  longitude: 'Captura latitud y longitud juntas, en grados decimales.',
  precision: 'La precisión requiere coordenadas.',
  address_public: 'Máximo 500 caracteres.',
  address_private: 'Máximo 500 caracteres.',
  reveal_private_address: 'Para compartirla, escribe primero la dirección privada.',
  floor: 'El piso debe ser un número entero entre −10 y 300.',
  tower: 'La torre no puede pasar de 60 caracteres.',
  stage: 'Elige la etapa de entrega.',
  date: 'La fecha debe tener formato AAAA-MM-DD.',
  date_precision: 'La precisión de fecha requiere una fecha.',
  finish: 'El acabado no es válido.',
};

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
    if (error.reason === 'reveal_requires_private_address') {
      return 'Para compartir la dirección privada, primero escríbela.';
    }
    if (error.reason === 'invalid_parent') return 'La propiedad padre no es válida para este tipo.';
    if (error.reason === 'invalid_project_member') return 'Este tipo de propiedad no puede pertenecer a un proyecto.';
    if (error.reason === 'project_not_found') return 'El proyecto elegido ya no existe. Elige otro.';
    if (error.reason === 'kind_is_immutable') return 'El tipo de propiedad no se puede cambiar.';
    if (error.code === 'not_found') return 'Esta propiedad ya no existe.';
  }
  return friendlyError(error, 'No pudimos guardar la propiedad. Inténtalo de nuevo.');
}
