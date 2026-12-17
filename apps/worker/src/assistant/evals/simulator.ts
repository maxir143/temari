/**
 * Lead simulator for live evals ("decisions API"): classify the assistant's reply into a
 * bot act, pick a real lead reply from the pool for (phase, bot act, lead act), and fill its
 * placeholders from one fake identity that stays the same for the whole conversation.
 * Data: ./data (real scrubbed conversations, see README). Deterministic for a given seed.
 */
import { readFileSync } from 'node:fs';
import { Faker, en, es, es_MX } from '@faker-js/faker';

export type Locale = 'es-MX' | 'es-ES';
export type PoolEntry = { template: string; weight: number; slots: Record<string, unknown>; button: boolean; locale: Locale };
export type Pool = { phase: string; bot_act: string; lead_act: string; entries: PoolEntry[] };
export type Persona = {
  id: string; locale: Locale; market: 'MX' | 'ES'; lead_type: string | null; slots: Record<string, unknown>;
  outcome_tier: string | null; acts: string[];
};
export type Property = { name: string; code: string | null; country: string | null; price: number; currency: string; colonia: string | null; city: string | null };
export type Regression = {
  id: string; locale: Locale; failure: string; phase: string; bot_act: string; lead_act: string;
  context: Array<{ by: string; text: string }>; bad_reply: string;
};

function jsonl<T>(name: string): T[] {
  return readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as T);
}

let cache: {
  pools: Pool[]; personas: Persona[]; properties: Property[]; regressions: Regression[];
  flow: { lead_reply: Record<string, Record<string, number>> };
} | undefined;

/** The committed eval data, parsed once per process. */
export function evalData() {
  cache ??= {
    pools: jsonl<Pool>('pools.jsonl'),
    personas: jsonl<Persona>('personas.jsonl'),
    properties: jsonl<Property>('properties.jsonl'),
    regressions: jsonl<Regression>('regressions.jsonl'),
    flow: JSON.parse(readFileSync(new URL('./data/flow.json', import.meta.url), 'utf8')),
  };
  return cache;
}

// ---------------------------------------------------------------------------------------
// Bot-act classifier: which question or move the assistant's reply makes. Ordered rules.
// shortcut: Spanish regex rules; swap for a model classifier scored on data/bot_acts.jsonl.

const OUTCOME_RULES: Array<[string, RegExp]> = [
  ['confirm_appointment', /visita agendada|cita (?:agendada|confirmada)|qued[oó] (?:agendad|confirmad)/i],
  ['handoff_notice', /un agente te escribir[aá]|(?:asesor|agente)[^.?!]{0,30}(?:te )?(?:contactar[aá]|escribir[aá]|llamar[aá])|se pondr[aá] en contacto/i],
];
const PRICE = /\$\s?[\d.,]{4,}|[\d.,]{4,}\s?(?:€|mxn|eur|usd)|[\d.,]+\s?m²/gi;
const QUESTION_RULES: Array<[string, RegExp]> = [
  ['offer_slots', /horario|disponibilidad para|qu[eé] d[ií]a|a qu[eé] hora|te (?:queda|acomoda)|agendar (?:una|la) visita|\d{1,2}:\d{2}/i],
  ['ask_budget', /presupuesto|rango de (?:precio|inversi)|cu[aá]nto (?:quieres|piensas|buscas|planeas) (?:invertir|gastar)/i],
  ['ask_zone', /\bzonas?\b|colonia|barrio|d[oó]nde (?:buscas|te gustar)/i],
  ['ask_bedrooms', /rec[aá]maras|habitaciones|dormitorios/i],
  ['ask_property_type', /tipo de (?:inmueble|propiedad)|casa o (?:depa|departamento|piso)|(?:departamento|piso) o casa/i],
  ['ask_operation', /comprar o (?:rentar|alquilar)|compra o (?:renta|alquiler)/i],
  ['ask_timing', /para cu[aá]ndo|cu[aá]ndo (?:piensas|planeas|te gustar[ií]a)|plazo/i],
  ['ask_purpose', /para vivir|como inversi[oó]n|uso (?:que|le) (?:le )?dar/i],
  ['ask_financing', /cr[eé]dito|hipoteca|financiamiento|de contado|recursos propios/i],
  ['ask_name', /tu nombre|c[oó]mo te llamas|con qui[eé]n tengo el gusto/i],
  ['ask_contact', /correo|tel[eé]fono|n[uú]mero de contacto/i],
  ['ask_open', /en qu[eé] (?:te )?puedo ayudar|c[oó]mo te (?:puedo )?ayudar|qu[eé] (?:est[aá]s )?buscando|qu[eé] (?:tipo de )?(?:propiedad|inmueble) buscas|cu[eé]ntame/i],
];
const CLOSE = /que tengas (?:un )?(?:buen|excelente)|hasta pronto|quedo a tus [oó]rdenes|cualquier (?:duda|cosa|pregunta)|aqu[ií] (?:estoy|sigo)|con gusto te (?:ayudo|apoyo)|saludos/i;

/**
 * Leads answer the last question, so it decides the act; a message listing priced
 * properties is a recommendation whatever it asks at the end.
 */
export function classifyBotAct(text: string): string {
  for (const [act, pattern] of OUTCOME_RULES) if (pattern.test(text)) return act;
  const prices = text.match(PRICE)?.length ?? 0;
  if (prices >= 2) return /(?:^|\n)\s*(?:[-*•]|\d+[.)]|🏠)/m.test(text) || prices >= 4 ? 'offer_properties' : 'share_property_detail';
  const questions = text.split(/(?<=[.!?\n])\s+|(?=¿)/u).filter((part) => part.includes('?'));
  for (const scope of [questions.at(-1) ?? '', text]) {
    for (const [act, pattern] of QUESTION_RULES) if (pattern.test(scope)) return act;
  }
  if (prices === 1) return 'share_property_detail';
  if (questions.length > 0) return 'clarify';
  return CLOSE.test(text) ? 'close' : 'answer_question';
}

/** Bot acts whose lead replies look alike; the classifier is scored at this level. */
const FAMILY: Record<string, string> = {
  ask_open: 'open', clarify: 'open', answer_question: 'open', close: 'open',
  offer_properties: 'recommend', share_property_detail: 'recommend', share_media: 'recommend',
};
export const actFamily = (act: string): string => FAMILY[act] ?? act;

const PHASE_OF: Record<string, string> = {
  welcome_template: 'first_contact', none: 'first_contact',
  reactivation_template: 'reactivation', campaign_template: 'reactivation', reengage_soft_rejection: 'reactivation',
  offer_properties: 'recommendation', share_property_detail: 'recommendation', share_media: 'recommendation',
  offer_slots: 'scheduling', confirm_appointment: 'scheduling', handoff_notice: 'handoff',
  human_advisor_message: 'handoff', close: 'closed',
};

// ---------------------------------------------------------------------------------------

/** Mulberry32: small, seedable, stable across Node versions. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function weighted<T>(items: T[], weight: (item: T) => number, random: () => number): T | undefined {
  const total = items.reduce((sum, item) => sum + weight(item), 0);
  let pick = random() * total;
  for (const item of items) {
    pick -= weight(item);
    if (pick < 0) return item;
  }
  return items.at(-1);
}

const DAY = 86_400_000;

function formatDate(date: Date, format: string, locale: Locale): string {
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }).format(date);
  const day = part({ day: 'numeric' });
  const month = part({ month: 'numeric' });
  if (format === 'D/M') return `${day}/${month}`;
  if (format === 'D/M/YY') return `${day}/${month}/${part({ year: '2-digit' })}`;
  const long = `${day} de ${part({ month: 'long' })}`;
  return format === 'dddd D de MMMM' ? `${part({ weekday: 'long' })} ${long}` : long;
}

/** One fake person, fixed for the whole simulated conversation. */
export type Identity = {
  firstName: string; lastName: string; phone: string; email: string; agentName: string; agentPhone: string;
  property: Property;
};

export type SimLead = {
  persona: Persona;
  identity: Identity;
  /** Fill every placeholder of a template from this lead's identity and the clock. */
  fill: (template: string) => string;
  /** The first inbound message (a first-contact pool). */
  opening: () => string;
  /** Answer the assistant's reply: classify it, pick a pool, fill a template. */
  reply: (botText: string) => { text: string; botAct: string; leadAct: string; phase: string };
};

const MOBILE = { MX: ['+5255', '+5233', '+5281'], ES: ['+346', '+347'] } as const;

/**
 * mode 'replay' follows the persona's real act sequence (a frozen personality);
 * mode 'sample' draws the next act from the real transition counts.
 */
export function createSimLead(options: { seed: number; locale?: Locale; mode?: 'replay' | 'sample'; now?: Date }): SimLead {
  const data = evalData();
  const random = rng(options.seed);
  const candidates = data.personas.filter((persona) => !options.locale || persona.locale === options.locale);
  const persona = candidates[Math.floor(random() * candidates.length)]!;
  const locale = persona.locale;
  const faker = new Faker({ locale: [locale === 'es-MX' ? es_MX : es, es, en] });
  faker.seed(options.seed);
  const firstName = faker.person.firstName();
  const lastName = faker.person.lastName();
  const phone = () => faker.helpers.arrayElement(MOBILE[persona.market]) + faker.string.numeric({ length: 8, allowLeadingZeros: false });
  const properties = data.properties.filter((property) => property.country === persona.market);
  const identity: Identity = {
    firstName, lastName, phone: phone(),
    email: faker.internet.email({ firstName, lastName, provider: 'ejemplo.test' }).toLowerCase(),
    agentName: faker.person.firstName(), agentPhone: phone(),
    property: properties[Math.floor(random() * properties.length)] ?? data.properties[0]!,
  };
  const now = options.now ?? new Date();
  const mode = options.mode ?? 'replay';
  let phase = 'first_contact';
  let turn = 0;

  const fill = (template: string): string => template.replace(/\{\{([^}]+)\}\}/g, (_match, key: string) => {
    const date = /^date([+-]\d+)d\|(.+)$/.exec(key);
    if (date) return formatDate(new Date(now.getTime() + Number(date[1]) * DAY), date[2]!, locale);
    switch (key) {
      case 'lead.first_name': return identity.firstName;
      case 'lead.last_name': return identity.lastName;
      case 'lead.full_name': return `${identity.firstName} ${identity.lastName}`;
      case 'lead.phone': return identity.phone;
      case 'lead.email': return identity.email;
      case 'agent.name': return identity.agentName;
      case 'agent.phone': return identity.agentPhone;
      case 'agent.email': return `${identity.agentName.toLowerCase()}@inmobiliaria.test`;
      case 'property.name': return identity.property.name;
      case 'property.code': return identity.property.code ?? identity.property.name;
      case 'listing_url': return `https://portal.example/inmueble/${identity.property.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      case 'phone': return identity.agentPhone;
      case 'email': return `contacto@inmobiliaria.test`;
      case 'person': return identity.agentName;
      default: return '';  // id_doc, social_url: nothing a test needs
    }
  });

  /** Entries that do not contradict what this persona said (budget ±30%, currency, bedrooms). */
  const compatible = (entry: PoolEntry): boolean => {
    for (const key of ['budget_max', 'currency', 'bedrooms', 'operation'] as const) {
      const mine = persona.slots[key];
      const theirs = entry.slots[key];
      if (mine === undefined || theirs === undefined) continue;
      if (typeof mine === 'number' && typeof theirs === 'number') {
        if (Math.abs(mine - theirs) > 0.3 * mine) return false;
      } else if (String(mine).toLowerCase() !== String(theirs).toLowerCase()) return false;
    }
    return true;
  };

  // "[Imagen enviada…]", "[LOCATION]": media stand-ins answer only as media.
  const pickTemplate = (pools: Pool[], requireCompatible = true): string | undefined => {
    const entries = pools.flatMap((pool) => pool.entries.filter((entry) =>
      entry.locale === locale && (pool.lead_act === 'media_only' || !entry.template.startsWith('['))));
    // An incompatible entry contradicts what the persona already said; no entry beats a contradiction.
    const fitting = requireCompatible ? entries.filter(compatible) : entries;
    return fitting.length > 0 ? weighted(fitting, (entry) => entry.weight, random)?.template : undefined;
  };

  const choose = (botAct: string): { leadAct: string; template: string } => {
    const exact = data.pools.filter((pool) => pool.phase === phase && pool.bot_act === botAct);
    const here = exact.length > 0 ? exact
      : data.pools.filter((pool) => pool.phase === phase && actFamily(pool.bot_act) === actFamily(botAct));
    const wanted = mode === 'replay' ? persona.acts[turn] : undefined;
    const counts = data.flow.lead_reply[`${phase}|${botAct}`] ?? {};
    const acts = here.map((pool) => pool.lead_act);
    const leadAct = wanted && (acts.includes(wanted) || data.pools.some((pool) => pool.lead_act === wanted))
      ? wanted
      : weighted(acts, (act) => counts[act] ?? 1, random) ?? 'ack';
    const template = pickTemplate(here.filter((pool) => pool.lead_act === leadAct))
      ?? pickTemplate(data.pools.filter((pool) => pool.lead_act === leadAct))
      ?? pickTemplate(data.pools.filter((pool) => pool.lead_act === 'ack'))
      ?? pickTemplate(data.pools.filter((pool) => pool.lead_act === 'ack'), false)
      ?? '';
    return { leadAct, template };
  };

  return {
    persona, identity, fill,
    opening: () => {
      const { template } = choose('none');
      turn += 1;
      return fill(template);
    },
    reply: (botText) => {
      const botAct = classifyBotAct(botText);
      phase = PHASE_OF[botAct] ?? (phase === 'first_contact' ? 'profiling' : phase);
      const { leadAct, template } = choose(botAct);
      turn += 1;
      return { text: fill(template), botAct, leadAct, phase };
    },
  };
}
