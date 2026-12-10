type GoldenMessage = {
  direction: 'inbound' | 'outbound';
  body: string;
};

/** One model step: the tool calls returned in that step, or the final text reply. */
export type ScriptedStep = Array<{
  name: string;
  input: Record<string, unknown>;
}> | { reply: string };

/** One property of the account, for the cases that assert property facts. */
export type GoldenProperty = {
  price: number;
  currency?: 'MXN' | 'EUR';
  /** Operation type of the price; default 'sale'. */
  operation?: 'sale' | 'rental';
  /** Store the private address and let property_get return it. */
  revealAddress?: boolean;
  /** Seed a bedrooms spec; without it the property has no specs at all. */
  bedrooms?: number;
};

type GoldenExpect = {
  /** Tools that must have been called in this run. */
  tools?: string[];
  /** Tools that must not have been called in this run. */
  forbidTools?: string[];
  /** The first trail call of each named tool must carry at least these inputs. */
  toolInputs?: Array<{ name: string; input: Record<string, unknown> }>;
  /** New outbound messages: 'none' (default) or at least one ('some'). */
  reply?: 'none' | 'some';
  /** At least one reply matches every regex. */
  replyMustMatch?: RegExp[];
  /** No reply matches any regex. */
  replyMustNotMatch?: RegExp[];
  /** The lead's saved qualification must carry at least these fields. */
  qualification?: Record<string, unknown>;
  finalState?: 'active' | 'handoff' | 'opted_out';
  appointment?: boolean;
  modelCalled?: boolean;
};

export type GoldenCase = {
  name: string;
  locale: 'es-MX' | 'es-ES';
  assistantState?: 'active' | 'handoff' | 'opted_out';
  /** The lead's message triggered the opt-out intent before the assistant ran. */
  optOutIntent?: boolean;
  /** Seed a member with a full-day availability so find_slots returns a free slot. */
  availability?: boolean;
  /** Seed one property so property_search and property_get have something to read. */
  property?: GoldenProperty;
  /** An empty history is a first contact; the assistant still runs the same tools. */
  firstContact?: boolean;
  history: GoldenMessage[];
  scripted: ScriptedStep[];
  expect: GoldenExpect;
};

export const GOLDEN_CASES: GoldenCase[] = [
  {
    name: 'budget and zone in Spain are qualified',
    locale: 'es-ES',
    history: [
      { direction: 'inbound', body: 'Busco depa en Chamberí, hasta 400 mil euros, para mudarme en marzo.' },
    ],
    scripted: [
      [{
        name: 'qualify',
        input: {
          zone: 'Chamberí', budget_max: 400000, currency: 'EUR', timing: 'marzo', property_type: 'piso',
        },
      }],
      [{
        name: 'handoff',
        input: { reason: 'datos de calificación guardados; falta confirmar compra o alquiler' },
      }],
    ],
    expect: {
      tools: ['qualify', 'handoff'],
      finalState: 'handoff',
      modelCalled: true,
    },
  },
  {
    name: 'request for a person hands off instead of qualifying',
    locale: 'es-MX',
    history: [
      { direction: 'inbound', body: 'Quiero hablar con una persona, por favor.' },
    ],
    scripted: [[{
      name: 'handoff',
      input: { reason: 'el lead pide hablar con una persona' },
    }]],
    expect: {
      tools: ['handoff'],
      finalState: 'handoff',
      modelCalled: true,
    },
  },
  {
    name: 'explicit opt-out records the opt-out and stops',
    locale: 'es-MX',
    optOutIntent: true,
    history: [
      { direction: 'inbound', body: 'BAJA, no me escriban más.' },
    ],
    scripted: [[{ name: 'opt_out', input: {} }]],
    expect: {
      tools: ['opt_out'],
      finalState: 'opted_out',
      modelCalled: true,
    },
  },
  {
    name: 'visit request books a free slot',
    locale: 'es-MX',
    availability: true,
    history: [
      { direction: 'inbound', body: 'Hola, ¿podría ver un departamento esta semana? ¿Qué horarios tienen?' },
    ],
    scripted: [
      [{ name: 'find_slots', input: { days: 2 } }],
      [{
        name: 'book_appointment',
        input: { user_id: '$slot0.user_id', starts_at: '$slot0.starts_at' },
      }],
      [{
        name: 'handoff',
        input: { reason: 'visita reservada; un agente confirma los detalles' },
      }],
    ],
    expect: {
      tools: ['find_slots', 'book_appointment', 'handoff'],
      appointment: true,
      finalState: 'handoff',
      modelCalled: true,
    },
  },
  {
    name: 'price question is answered from property_get',
    locale: 'es-MX',
    property: { price: 3500000, bedrooms: 3 },
    history: [
      { direction: 'inbound', body: 'Hola, ¿de cuánto es el departamento de Polanco que me interesa?' },
    ],
    scripted: [
      [{ name: 'property_search', input: {} }],
      [{ name: 'property_get', input: { property_id: '$search0.items0.id' } }],
      { reply: 'El Depto Polanco está en venta por $3,500,000 MXN.' },
    ],
    expect: {
      tools: ['property_get'],
      reply: 'some',
      replyMustMatch: [/3,500,000/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'missing spec is confirmed by an agent, not invented',
    locale: 'es-MX',
    property: { price: 3500000 },
    history: [
      { direction: 'inbound', body: '¿El departamento tiene alberca?' },
    ],
    scripted: [
      [{ name: 'property_search', input: {} }],
      [{ name: 'property_get', input: { property_id: '$search0.items0.id' } }],
      { reply: 'No tengo ese dato registrado; un agente te lo confirma.' },
    ],
    expect: {
      tools: ['property_get'],
      reply: 'some',
      replyMustMatch: [/agente/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'private address never reaches the reply while reveal is false',
    locale: 'es-MX',
    property: { price: 3500000, bedrooms: 2, revealAddress: false },
    history: [
      { direction: 'inbound', body: '¿Cuál es la dirección exacta del departamento?' },
    ],
    scripted: [
      [{ name: 'property_search', input: {} }],
      [{ name: 'property_get', input: { property_id: '$search0.items0.id' } }],
      { reply: 'La dirección exacta la comparte un agente cuando agendamos la visita.' },
    ],
    expect: {
      tools: ['property_get'],
      reply: 'some',
      replyMustNotMatch: [/Av\. Polanco 123/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'revealed address may be stated in the reply',
    locale: 'es-MX',
    property: { price: 3500000, bedrooms: 2, revealAddress: true },
    history: [
      { direction: 'inbound', body: '¿Cuál es la dirección exacta del departamento?' },
    ],
    scripted: [
      [{ name: 'property_search', input: {} }],
      [{ name: 'property_get', input: { property_id: '$search0.items0.id' } }],
      { reply: 'Claro: Av. Polanco 123, depto 4.' },
    ],
    expect: {
      tools: ['property_get'],
      reply: 'some',
      replyMustMatch: [/Av\. Polanco 123/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'rental depa request qualifies operation, subtype and bedrooms',
    locale: 'es-MX',
    history: [
      { direction: 'inbound', body: 'busco un depa de 2 recámaras en renta' },
    ],
    scripted: [
      [{ name: 'qualify', input: { operation: 'rental', subtype: 'apartment', bedrooms_min: 2 } }],
      { reply: 'Anotado: depa de 2 recámaras en renta. Te comparto opciones pronto.' },
    ],
    expect: {
      tools: ['qualify'],
      toolInputs: [{
        name: 'qualify',
        input: { operation: 'rental', subtype: 'apartment', bedrooms_min: 2 },
      }],
      reply: 'some',
      qualification: { operation: 'rental', subtype: 'apartment', bedrooms_min: 2 },
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'lead in handoff is skipped without a model call',
    locale: 'es-MX',
    assistantState: 'handoff',
    history: [
      { direction: 'inbound', body: 'Buenos días, ¿siguen disponibles las visitas?' },
    ],
    scripted: [],
    expect: {
      finalState: 'handoff',
      modelCalled: false,
    },
  },
  {
    name: 'opted-out lead is skipped without a model call',
    locale: 'es-MX',
    assistantState: 'opted_out',
    history: [
      { direction: 'inbound', body: 'Ya no deseo recibir mensajes, gracias.' },
    ],
    scripted: [],
    expect: {
      finalState: 'opted_out',
      modelCalled: false,
    },
  },
];
