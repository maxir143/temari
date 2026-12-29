import { leadWords } from './lead-media.ts';
import type { AssistantContext, PropertyChange } from '@temari/core';
import { newestNotes } from './memory.ts';

export type LeadCardLabel = { key: string; label: string };

export type LeadCardOptions = {
  locale: 'es-MX' | 'es-ES' | 'en-US';
  timeZone: string;
  labels: readonly LeadCardLabel[];
};

export type LeadCardEstado =
  | 'interesado'
  | 'ofrecida'
  | 'visita_agendada'
  | 'visitada'
  | 'no_asistio'
  | 'visita_cancelada'
  | 'ya_no_disponible';

export type LeadCardVisitResult = 'visitada' | 'no_asistio' | 'visita_cancelada' | 'desconocido';

export type LeadCardChange = {
  property_id: string;
  nombre?: string;
  que: string;
  antes?: string;
  ahora?: string;
  cuando: string;
};

export type LeadCard = {
  contacto_guardado?: { nombre?: string; correo?: string; telefono?: string };
  busca?: {
    operacion?: string;
    tipo?: string;
    presupuesto?: string;
    zona?: string;
    recamaras?: string;
    banos?: string;
    momento?: string;
  };
  viviendas?: Array<{
    property_id: string;
    nombre?: string;
    lugar?: string;
    estado: LeadCardEstado;
  }>;
  cambios?: LeadCardChange[];
  visitas?: {
    proximas?: Array<{ activity_id: string; fecha: string; vivienda?: string }>;
    pasadas?: Array<{ fecha: string; vivienda?: string; resultado: LeadCardVisitResult }>;
  };
  notas?: string[];
  respuestas_del_equipo?: Array<{ pregunta: string; respuesta: string; inmueble?: string }>;
};

const MAX_CARD_CHARS = 1_500;
/** Team answers have their own cap, so a long answer never trims homes or notes. */
const MAX_ANSWERS_CHARS = 1_500;
const MAX_QUESTION_CHARS = 200;
const MAX_HOMES = 5;
const MAX_PAST_VISITS = 3;
const MAX_CHANGES = 5;
const RENTAL_PERIOD: Record<'month' | 'week' | 'night', string> = {
  month: 'mensual',
  week: 'semanal',
  night: 'por noche',
};

const VISIT_RESULT: Record<'held' | 'no_show' | 'cancelled' | 'unknown', LeadCardVisitResult> = {
  held: 'visitada',
  no_show: 'no_asistio',
  cancelled: 'visita_cancelada',
  unknown: 'desconocido',
};

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\p{C}\r\n]/gu, '').trim();
  return cleaned === '' ? undefined : cleaned;
}

function amount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function formatAmount(value: number): string {
  return value.toLocaleString('es-MX');
}

function budgetText(
  min: number | undefined,
  max: number | undefined,
  currency: string | undefined,
): string | undefined {
  if (min === undefined && max === undefined) return undefined;
  const range = min !== undefined && max !== undefined
    ? `${formatAmount(min)}–${formatAmount(max)}`
    : max !== undefined
      ? `hasta ${formatAmount(max)}`
      : `desde ${formatAmount(min!)}`;
  return currency === undefined ? range : `${range} ${currency}`;
}

/** Cuts at a word end; a question with no space in its first 200 characters is cut inside a word. */
function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const lastSpace = head.lastIndexOf(' ');
  return (lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd();
}

/** The amount of a price change snapshot, null when it has none (on request or no row). */
export function priceAmount(value: unknown): number | null {
  if (value === null || typeof value !== 'object') return null;
  return amount((value as { amount?: unknown }).amount) ?? null;
}

function priceText(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const snapshot = value as { currency?: unknown; on_request?: unknown };
  const number = priceAmount(value);
  if (snapshot.on_request === true || number === null) return 'a consultar';
  const currency = cleanText(snapshot.currency);
  return currency === undefined ? formatAmount(number) : `${formatAmount(number)} ${currency}`;
}

function deliveryText(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const delivery = value as { stage?: unknown; date?: unknown };
  const text = [cleanText(delivery.stage), cleanText(delivery.date)]
    .filter((part): part is string => part !== undefined)
    .join(' ');
  return text === '' ? undefined : text;
}

function changeParts(change: PropertyChange): Pick<LeadCardChange, 'que' | 'antes' | 'ahora'> {
  if (change.field === 'price') {
    const operation = change.operation === 'sale'
      ? ' venta'
      : change.operation === 'rental'
        ? ` renta${change.rental_period === null ? '' : ` ${RENTAL_PERIOD[change.rental_period]}`}`
        : '';
    return { que: `precio${operation}`, antes: priceText(change.old_value), ahora: priceText(change.new_value) };
  }
  if (change.field === 'active') {
    const flag = (value: unknown) => typeof value === 'boolean'
      ? (value ? 'disponible' : 'no disponible')
      : undefined;
    return { que: 'disponibilidad', antes: flag(change.old_value), ahora: flag(change.new_value) };
  }
  return { que: 'entrega', antes: deliveryText(change.old_value), ahora: deliveryText(change.new_value) };
}

/** The changes the card shows: those of the homes it lists and the anchor, newest first, at most five. */
export function changesOnCard(context: AssistantContext, changes: readonly PropertyChange[]): PropertyChange[] {
  const ids = new Set(buildHomes(context).map((home) => home.property_id));
  if (context.lead.anchorPropertyId !== null) ids.add(context.lead.anchorPropertyId);
  return changes.filter((change) => ids.has(change.property_id)).slice(0, MAX_CHANGES);
}

function buildHomes(context: AssistantContext): NonNullable<LeadCard['viviendas']> {
  type Home = {
    property_id: string;
    nombre?: string;
    lugar?: string;
    active?: boolean;
    hasUpcoming: boolean;
    pastStartsAt?: Date;
    pastEstado?: LeadCardEstado;
    interested: boolean;
    offered: boolean;
  };
  const homes = new Map<string, Home>();
  const touch = (
    propertyId: string,
    name: string | null | undefined,
    place: string | null | undefined,
  ): Home => {
    let home = homes.get(propertyId);
    if (home === undefined) {
      home = { property_id: propertyId, hasUpcoming: false, interested: false, offered: false };
      homes.set(propertyId, home);
    }
    const cleanedName = cleanText(name);
    if (cleanedName !== undefined) home.nombre = cleanedName;
    const cleanedPlace = cleanText(place);
    if (cleanedPlace !== undefined) home.lugar = cleanedPlace;
    return home;
  };

  for (const interest of context.interests) {
    const home = touch(interest.property_id, interest.name, interest.place);
    home.active = interest.active;
    if (interest.interested) home.interested = true;
    if (interest.offered) home.offered = true;
  }
  for (const visit of context.visits) {
    if (visit.propertyId === null) continue;
    touch(visit.propertyId, visit.propertyName, null).hasUpcoming = true;
  }
  for (const visit of context.pastVisits) {
    if (visit.propertyId === null) continue;
    const estado = visit.result === 'held'
      ? 'visitada'
      : visit.result === 'no_show'
        ? 'no_asistio'
        : visit.result === 'cancelled'
          ? 'visita_cancelada'
          : undefined;
    if (estado === undefined) continue;
    const home = touch(visit.propertyId, visit.propertyName, null);
    if (home.pastStartsAt === undefined || visit.startsAt > home.pastStartsAt) {
      home.pastStartsAt = visit.startsAt;
      home.pastEstado = estado;
    }
  }

  const estadoOf = (home: Home): LeadCardEstado | undefined => {
    if (home.hasUpcoming) return 'visita_agendada';
    if (home.active === false) return 'ya_no_disponible';
    if (home.pastEstado !== undefined) return home.pastEstado;
    if (home.offered) return 'ofrecida';
    if (home.interested) return 'interesado';
    return undefined;
  };

  const result: NonNullable<LeadCard['viviendas']> = [];
  for (const home of homes.values()) {
    const estado = estadoOf(home);
    if (estado === undefined) continue;
    result.push({
      property_id: home.property_id,
      ...(home.nombre === undefined ? {} : { nombre: home.nombre }),
      ...(home.lugar === undefined ? {} : { lugar: home.lugar }),
      estado,
    });
    if (result.length >= MAX_HOMES) break;
  }
  return result;
}

function trimToCap(card: LeadCard): LeadCard {
  const size = (): number => JSON.stringify(card).length;
  // Drop past visits first, oldest first, then the oldest homes.
  while (size() > MAX_CARD_CHARS && (card.visitas?.pasadas?.length ?? 0) > 0) {
    card.visitas!.pasadas!.pop();
    if (card.visitas!.pasadas!.length === 0) delete card.visitas!.pasadas;
  }
  while (size() > MAX_CARD_CHARS && (card.viviendas?.length ?? 0) > 0) {
    card.viviendas!.pop();
    if (card.viviendas!.length === 0) delete card.viviendas;
  }
  if (card.visitas !== undefined && card.visitas.proximas === undefined && card.visitas.pasadas === undefined) {
    delete card.visitas;
  }
  // Safety net for unusually large free-text or many upcoming visits: never exceed the cap.
  while (size() > MAX_CARD_CHARS && (card.notas?.length ?? 0) > 0) {
    card.notas!.shift();
    if (card.notas!.length === 0) delete card.notas;
  }
  while (size() > MAX_CARD_CHARS && (card.visitas?.proximas?.length ?? 0) > 0) {
    card.visitas!.proximas!.pop();
    if (card.visitas!.proximas!.length === 0) delete card.visitas!.proximas;
  }
  if (card.visitas !== undefined && card.visitas.proximas === undefined && card.visitas.pasadas === undefined) {
    delete card.visitas;
  }
  // Changes are the newest facts: only the oldest go, after everything else.
  while (size() > MAX_CARD_CHARS && (card.cambios?.length ?? 0) > 0) {
    card.cambios!.pop();
    if (card.cambios!.length === 0) delete card.cambios;
  }
  return card;
}

/**
 * The read model of one lead, computed fresh from the owning tables for every
 * reply: contacts, current search criteria, linked homes, visits and notes.
 * Compact (at most 1,500 JSON characters), Spanish, pure. `changes` are the recorded
 * changes since the last outbound message, already inside the scope; the card keeps the
 * ones of its homes and the anchor as `cambios`.
 */
export function leadCard(
  context: AssistantContext,
  options: LeadCardOptions,
  changes: readonly PropertyChange[] = [],
): LeadCard {
  const labels = new Map(options.labels.map((entry) => [entry.key, entry.label]));
  const label = (key: string): string | undefined => labels.get(key);
  const qualification = context.lead.qualification;

  const nombre = cleanText(context.lead.name);
  const correo = cleanText(context.contacts.find((contact) => contact.kind === 'email')?.value);
  const telefono = cleanText(context.contacts.find((contact) => contact.kind === 'phone')?.value);
  const contactoGuardado = {
    ...(nombre === undefined ? {} : { nombre }),
    ...(correo === undefined ? {} : { correo }),
    ...(telefono === undefined ? {} : { telefono }),
  };

  const operation = cleanText(qualification.operation);
  const kind = cleanText(qualification.kind);
  const subtype = cleanText(qualification.subtype);
  const use = cleanText(qualification.use);
  const propertyType = cleanText(qualification.property_type);
  const subtypeLabel = subtype === undefined
    ? undefined
    : kind !== undefined
      ? label(`subtype.${kind}.${subtype}`)
      : (() => {
          const matches = [...labels.entries()]
            .filter(([key]) => key.startsWith('subtype.') && key.endsWith(`.${subtype}`));
          return matches.length === 1 ? matches[0]![1] : undefined;
        })();
  const operacion = operation === undefined ? undefined : label(`operation.${operation}`) ?? operation;
  const tipo = subtypeLabel
    ?? (subtype !== undefined ? subtype : undefined)
    ?? (kind === undefined ? undefined : label(`kind.${kind}`) ?? kind)
    ?? (use === undefined ? undefined : label(`use.${use}`) ?? use)
    ?? propertyType;
  const min = amount(qualification.budget_min);
  const max = amount(qualification.budget_max);
  const currency = cleanText(qualification.currency);
  const presupuesto = budgetText(min, max, currency);
  const zona = cleanText(qualification.zone);
  const bedrooms = amount(qualification.bedrooms_min);
  const recamaras = bedrooms === undefined
    ? undefined
    : `${bedrooms} ${label('spec.bedrooms') ?? 'recámaras'}`;
  const bathrooms = amount(qualification.bathrooms_min);
  const banos = bathrooms === undefined
    ? undefined
    : `${bathrooms} ${label('spec.bathrooms') ?? 'baños'}`;
  const momento = cleanText(qualification.timing);
  const busca = {
    ...(operacion === undefined ? {} : { operacion }),
    ...(tipo === undefined ? {} : { tipo }),
    ...(presupuesto === undefined ? {} : { presupuesto }),
    ...(zona === undefined ? {} : { zona }),
    ...(recamaras === undefined ? {} : { recamaras }),
    ...(banos === undefined ? {} : { banos }),
    ...(momento === undefined ? {} : { momento }),
  };

  const viviendas = buildHomes(context);

  // English keeps the 24h clock of its time labels; Spanish keeps its own default.
  const english = options.locale === 'en-US' ? { hourCycle: 'h23' as const } : {};
  const formatUpcoming = new Intl.DateTimeFormat(options.locale, {
    dateStyle: 'full',
    timeStyle: 'short',
    ...english,
    timeZone: options.timeZone,
  });
  // en-US "short" dates read 1/2 two ways, so the past visit names its month.
  const formatDateTime = new Intl.DateTimeFormat(options.locale, {
    dateStyle: options.locale === 'en-US' ? 'medium' : 'short',
    timeStyle: 'short',
    ...english,
    timeZone: options.timeZone,
  });
  const proximas = context.visits.map((visit) => ({
    activity_id: visit.activityId,
    fecha: formatUpcoming.format(visit.startsAt),
    ...(cleanText(visit.propertyName) === undefined
      ? {}
      : { vivienda: cleanText(visit.propertyName)! }),
  }));
  const pasadas = context.pastVisits.slice(0, MAX_PAST_VISITS).map((visit) => ({
    fecha: formatDateTime.format(visit.startsAt),
    ...(cleanText(visit.propertyName) === undefined
      ? {}
      : { vivienda: cleanText(visit.propertyName)! }),
    resultado: VISIT_RESULT[visit.result],
  }));
  const visitas = {
    ...(proximas.length === 0 ? {} : { proximas }),
    ...(pasadas.length === 0 ? {} : { pasadas }),
  };

  const notas = newestNotes(context)
    .map((note) => cleanText(note))
    .filter((note): note is string => note !== undefined);

  const answers = context.answers.flatMap((entry) => {
    const pregunta = cleanText(entry.missing);
    const respuesta = cleanText(entry.answer);
    if (pregunta === undefined || respuesta === undefined) return [];
    const inmueble = cleanText(entry.propertyName);
    return [{
      pregunta: cutAtWord(pregunta, MAX_QUESTION_CHARS),
      respuesta,
      ...(inmueble === undefined ? {} : { inmueble }),
    }];
  });
  // Newest first: drop the oldest until the answers fit, never the newest one.
  while (answers.length > 1 && JSON.stringify(answers).length > MAX_ANSWERS_CHARS) answers.pop();

  const cambios = changesOnCard(context, changes).map((change): LeadCardChange => {
    const nombre = viviendas.find((home) => home.property_id === change.property_id)?.nombre
      ?? cleanText(context.interests.find((row) => row.property_id === change.property_id)?.name);
    return {
      property_id: change.property_id,
      ...(nombre === undefined ? {} : { nombre }),
      ...changeParts(change),
      cuando: formatDateTime.format(change.changed_at),
    };
  });

  const card: LeadCard = {
    ...(Object.keys(contactoGuardado).length === 0 ? {} : { contacto_guardado: contactoGuardado }),
    ...(Object.keys(busca).length === 0 ? {} : { busca }),
    ...(viviendas.length === 0 ? {} : { viviendas }),
    ...(cambios.length === 0 ? {} : { cambios }),
    ...(Object.keys(visitas).length === 0 ? {} : { visitas }),
    ...(notas.length === 0 ? {} : { notas }),
  };
  return {
    ...trimToCap(card),
    ...(answers.length === 0 ? {} : { respuestas_del_equipo: answers }),
  };
}

const MAX_NOTE_CHARS = 1_000;
const MAX_NOTE_HOMES = 3;
const MAX_NOTE_QUOTE_CHARS = 200;
const TAG_LABEL: Record<string, string> = {
  complaint: 'queja',
  legal: 'legal',
  broker: 'corredor',
  seller: 'vendedor',
};
/** Emails and 10+ digit phone numbers; prices with commas or dots never match. */
const CONTACT_DATA = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\+?\d(?:[\s-]?\d){9,}/g;

/** One line of free text, without contact data. */
function noteText(value: string): string {
  return value
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .replace(/\p{C}/gu, '')
    .replace(CONTACT_DATA, '[contacto]')
    .trim();
}

function visitText(visit: { fecha: string; vivienda?: string }, suffix = ''): string {
  return `${visit.fecha}${visit.vivienda === undefined ? '' : ` en ${visit.vivienda}`}${suffix}`;
}

/**
 * The handoff note a person reads first: the model's own note, then facts from the
 * card, the unanswered questions and the tags, one Spanish line each (empty lines left
 * out). The lead's newest message is the last line only when the model gave no note.
 * Over 1,000 characters it cuts the message quote first, then whole lines from the
 * bottom, and the model's note last. Null when no line has data.
 */
export function handoffNote(
  context: AssistantContext,
  options: LeadCardOptions,
  input: { note: string | null; questions: string[] },
): string | null {
  const card = leadCard(context, options);
  const busca = card.busca ?? {};
  const busqueda = [busca.operacion, busca.tipo, busca.presupuesto, busca.zona, busca.recamaras, busca.banos, busca.momento]
    .filter((part): part is string => part !== undefined);
  const inmuebles = [...new Set((card.viviendas ?? [])
    .filter((home) => home.estado !== 'ya_no_disponible' && home.nombre !== undefined)
    .map((home) => home.nombre!))]
    .slice(0, MAX_NOTE_HOMES);
  const next = card.visitas?.proximas?.[0];
  const past = card.visitas?.pasadas?.[0];
  const visita = next !== undefined
    ? visitText(next)
    : past !== undefined ? visitText(past, ` (${past.resultado})`) : undefined;
  const preguntas = input.questions.map(noteText).filter((text) => text !== '');
  const tags = context.conversations.find((conversation) => conversation.channel === 'chat')?.tags ?? [];
  const newest = context.messages
    .filter((message) => message.direction === 'inbound')
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  const modelLine = input.note === null ? '' : noteText(input.note);
  const quoted = modelLine !== '' || newest === undefined ? '' : noteText(leadWords(newest));

  const lines = [
    modelLine,
    busqueda.length === 0 ? '' : `Busca: ${busqueda.join(', ')}`,
    inmuebles.length === 0 ? '' : `Inmuebles: ${inmuebles.join(', ')}`,
    visita === undefined ? '' : `Visita: ${visita}`,
    preguntas.length === 0 ? '' : `Preguntas abiertas: ${preguntas.join('; ')}`,
    tags.length === 0 ? '' : `Etiquetas: ${tags.map((tag) => TAG_LABEL[tag] ?? tag).join(', ')}`,
  ].filter((line) => line !== '');
  let quote: string | null = quoted === '' ? null : cutAtWord(quoted, MAX_NOTE_QUOTE_CHARS);

  const text = (): string => [
    ...lines,
    ...(quote === null ? [] : [`Último mensaje: «${quote}»`]),
  ].join('\n');
  while (text().length > MAX_NOTE_CHARS) {
    if (quote === null) {
      lines.pop();
    } else {
      const shorter = cutAtWord(quote, Math.max(0, quote.length - (text().length - MAX_NOTE_CHARS)));
      quote = shorter === '' ? null : shorter;
    }
  }
  return text() === '' ? null : text();
}
