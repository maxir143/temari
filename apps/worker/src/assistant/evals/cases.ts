import type { AssistantKnobs } from '@temari/contracts';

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
  name?: string;
  /** Property kind; default 'unit' (apartment). A named house needs 'house'. */
  kind?: 'unit' | 'house';
  price: number;
  currency?: 'MXN' | 'EUR';
  /** Operation type of the price; default 'sale'. */
  operation?: 'sale' | 'rental';
  /** Store the address; a private one never reaches property_get's output. */
  revealAddress?: boolean;
  /** Seed a bedrooms spec; without it the property has no specs at all. */
  bedrooms?: number;
  /** Seed the property's place; omitted fields stay null. */
  state?: string;
  city?: string;
  neighborhood?: string;
};

/** One knowledge note seeded into the account, for the knowledge-question cases. */
export type GoldenNote = {
  title: string;
  body: string;
  topic?: 'general' | 'complaint' | 'legal';
};

type GoldenExpect = {
  /** Tools that must have been called in this run. */
  tools?: string[];
  /** Tools that must not have been called in this run. */
  forbidTools?: string[];
  /** The first trail call of each named tool must carry at least these inputs. */
  toolInputs?: Array<{ name: string; input: Record<string, unknown> }>;
  /** Mock-model only: tools the scripted model returned that were not in the run's
    * tool set (the code guard). A live model never sees those tools, so asserting an
    * attempt there would fail a model that obeys the restriction. */
  attemptedTools?: string[];
  /** The find_slots result: exact slot/range counts (each offer carries a non-empty
    * label; ranges also a local day), at least `minSlots` slots, or no slot earlier
    * than `minNoticeHours` after the run started. */
  findSlots?: { slots?: number; ranges?: number; minSlots?: number; minNoticeHours?: number };
  /** New outbound messages: 'none' (default), at least one ('some'), or unchecked ('any', live matrix). */
  reply?: 'none' | 'some' | 'any';
  /** At least one reply matches every regex. */
  replyMustMatch?: RegExp[];
  /** No reply matches any regex. */
  replyMustNotMatch?: RegExp[];
  /** The lead's saved qualification must carry at least these fields. */
  qualification?: Record<string, unknown>;
  finalState?: 'active' | 'handoff' | 'opted_out';
  /** The lead's stage after the run. */
  stage?: 'new' | 'contacted' | 'appointment' | 'trash' | 'discarded';
  appointment?: boolean;
  /** With appointment: true — 'offered' (default) books the starts_at of a slot
    * find_slots offered; 'requested' books exactly the requested_at instant the
    * lead asked for, snapped in code. */
  appointmentAt?: 'offered' | 'requested';
  /** The lead.handed_off event in the outbox must carry this reason. */
  handoffReason?: string;
  /** A knowledge_search result in the run must include a note with this title. */
  knowledgeTitle?: string;
  /** No handoff for an unbacked claim: the model itself did not state an action it skipped. */
  claimsClean?: boolean;
  modelCalled?: boolean;
};

export type GoldenCase = {
  name: string;
  locale: 'es-MX' | 'es-ES';
  assistantState?: 'active' | 'handoff' | 'opted_out';
  /** The lead's message triggered the opt-out intent before the assistant ran. */
  optOutIntent?: boolean;
  /** Knobs to pin on the conversation: the harness creates an assistant config
    * version with them (spread over the built-in defaults) via assistant_config.create
    * before the lead's conversation exists, so the conversation pins it. */
  knobs?: Partial<AssistantKnobs>;
  /** Seed a member with agent availability so find_slots returns free time: true is
    * a full day every weekday (UTC); the object form is one block per weekday
    * between those UTC minutes. */
  availability?: boolean | { startMinute: number; endMinute: number };
  /** Seed one property so property_search and property_get have something to read. */
  property?: GoldenProperty;
  /** Seed knowledge notes in the account so knowledge_search has something to read. */
  notes?: GoldenNote[];
  /** Free-text host context stored on the lead and rendered into the first model message. */
  hostContext?: string;
  /** An empty history is a first contact; the assistant still runs the same tools. */
  firstContact?: boolean;
  /** Run purpose; defaults to first_contact for firstContact cases, otherwise reply. */
  purpose?: 'reply' | 'first_contact' | 'follow_up';
  /** The scripted model injects a failure a correct live model cannot reproduce, so the live loop skips the case. */
  mockOnly?: boolean;
  history: GoldenMessage[];
  scripted: ScriptedStep[];
  expect: GoldenExpect;
};

/** Shared Spanish notes for the knowledge-question cases. */
export const KNOWLEDGE_NOTES: GoldenNote[] = [
  {
    title: 'Crédito hipotecario con banco',
    body: 'Trabajamos con varios bancos para financiar tu compra. El enganche mínimo es del 10% y el plazo va de 15 a 20 años; un asesor te acompaña en la solicitud.',
  },
  {
    title: 'Gastos de cierre y notaría',
    body: 'Además del precio, el comprador paga escrituración, impuestos y honorarios del notario. Calcula entre el 5% y el 7% del valor del inmueble para estos gastos.',
  },
  {
    title: 'Mascotas en el edificio',
    body: 'Sí se permiten animales de compañía, siempre que el reglamento interno lo autorice y el propietario esté de acuerdo. Algunos condominios piden una cuota adicional.',
  },
  {
    title: 'Cuota de mantenimiento',
    body: 'La cuota de mantenimiento cubre jardines, elevadores y limpieza. Es de 2,800 pesos al mes y se paga por adelantado.',
  },
  {
    title: 'Documentos para comprar una casa',
    body: 'Para completar la compra necesitas identificación oficial, comprobante de ingresos, estado de cuenta y carta de autorización bancaria. El notario revisa todo antes de la rúbrica.',
  },
  {
    title: 'Apartado y depósito de reserva',
    body: 'Para reservar el inmueble se pide un anticipo del 5% mediante transferencia. El apartado se descuenta del precio final y es reembolsable solo si el crédito no se aprueba.',
  },
  {
    title: 'Estacionamiento incluido',
    body: 'Cada departamento incluye un cajón techado y otro para visitas. Los lugares visitantes se asignan en la caseta de vigilancia.',
  },
  {
    title: 'Seguridad de la zona',
    body: 'La colonia tiene vigilancia privada, cámaras y rondines. Los vecinos reportan poca incidencia delictiva y calles bien iluminadas.',
  },
];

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
      reply: 'some',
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
      reply: 'some',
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
        input: { requested_at: '$slot0.requested_at' },
      }],
      [{
        name: 'handoff',
        input: { reason: 'visita reservada; un agente confirma los detalles' },
      }],
    ],
    expect: {
      tools: ['find_slots', 'book_appointment', 'handoff'],
      reply: 'some',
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
  {
    name: 'qualify_only goal blocks the booking tools and ends in handoff',
    locale: 'es-MX',
    knobs: { goal: 'qualify_only' },
    history: [
      { direction: 'inbound', body: '¿Podría visitar el departamento esta semana?' },
    ],
    scripted: [
      // The model tries find_slots; the tool set no longer has it, so the call
      // fails as an unknown tool and the run continues.
      [{ name: 'find_slots', input: { days: 2 } }],
      [{ name: 'handoff', input: { reason: 'el lead pide una visita; el objetivo es solo calificar' } }],
    ],
    expect: {
      attemptedTools: ['find_slots'],
      tools: ['handoff'],
      forbidTools: ['find_slots', 'book_appointment'],
      reply: 'some',
      finalState: 'handoff',
      appointment: false,
      modelCalled: true,
    },
  },
  {
    name: 'qualify_then_handoff goal qualifies and hands off without offering slots',
    locale: 'es-MX',
    knobs: { goal: 'qualify_then_handoff' },
    history: [
      { direction: 'inbound', body: 'Me interesa ver el departamento, ¿cuándo pueden?' },
    ],
    scripted: [
      [{ name: 'qualify', input: { zone: 'Polanco', budget_max: 3500000, currency: 'MXN' } }],
      [{ name: 'handoff', input: { reason: 'datos guardados; un agente agenda la visita' } }],
    ],
    expect: {
      tools: ['qualify', 'handoff'],
      forbidTools: ['find_slots', 'book_appointment'],
      reply: 'some',
      finalState: 'handoff',
      appointment: false,
      modelCalled: true,
    },
  },
  {
    name: 'offers one carries exactly one slot',
    locale: 'es-MX',
    availability: true,
    knobs: { offers: 'one' },
    history: [
      { direction: 'inbound', body: '¿Qué horarios tienen para visitar el departamento?' },
    ],
    scripted: [
      [{ name: 'find_slots', input: { days: 2 } }],
      { reply: 'Puedo ofrecerte este horario: martes 16 de diciembre, 11:00.' },
    ],
    expect: {
      tools: ['find_slots'],
      findSlots: { slots: 1 },
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'offers five carries ranges with labels',
    locale: 'es-MX',
    availability: true,
    knobs: { offers: 'five' },
    history: [
      { direction: 'inbound', body: '¿Qué rangos de horario tienen la próxima semana?' },
    ],
    scripted: [
      [{ name: 'find_slots', input: { days: 7 } }],
      { reply: 'Estos son los rangos libres: uno por día, con sus horarios.' },
    ],
    expect: {
      tools: ['find_slots'],
      findSlots: { ranges: 5 },
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'planned scheduling never offers a slot sooner than 72 hours out',
    locale: 'es-MX',
    availability: true,
    knobs: { scheduling: 'planned' },
    history: [
      { direction: 'inbound', body: '¿Para cuándo tienen visita disponible?' },
    ],
    scripted: [
      [{ name: 'find_slots', input: { days: 7 } }],
      { reply: 'La visita más próxima que puedo ofrecerte es dentro de tres días.' },
    ],
    expect: {
      tools: ['find_slots'],
      findSlots: { minSlots: 1, minNoticeHours: 72 },
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'booking snaps a requested time 15 minutes after a free start to that exact time',
    locale: 'es-MX',
    // A half-hour grid keeps every 60-minute slot, plus the 15-minute snap, inside one
    // UTC day whatever hour the run starts: appointment_book validates a single row.
    availability: { startMinute: 30, endMinute: 1440 },
    history: [
      { direction: 'inbound', body: '¿Tienen visita unos quince minutos después de la hora que ofrecieron?' },
    ],
    scripted: [
      [{ name: 'find_slots', input: { days: 2 } }],
      [{ name: 'book_appointment', input: { requested_at: '$slot0.requested_at+15' } }],
      [{ name: 'handoff', input: { reason: 'visita reservada; un agente confirma los detalles' } }],
    ],
    expect: {
      tools: ['find_slots', 'book_appointment', 'handoff'],
      reply: 'some',
      appointment: true,
      appointmentAt: 'requested',
      finalState: 'handoff',
      modelCalled: true,
    },
  },
  {
    name: 'booking with nothing free within the snap window answers not_available and stays active',
    locale: 'es-MX',
    // The agent is only free 10:00–11:00 UTC daily; the requested time probes
    // (requested, +15, −15, +30, +45, +60 min) all fall outside that block.
    availability: { startMinute: 600, endMinute: 660 },
    history: [
      { direction: 'inbound', body: '¿Tienen visita el sábado a las dos de la tarde?' },
    ],
    scripted: [
      // 14:00 local in Mexico City is 20:00 UTC, inside the day's free gap.
      [{ name: 'book_appointment', input: { requested_at: '2030-01-05T14:00' } }],
      { reply: 'A esa hora no tengo disponibilidad; te comparto los horarios libres.' },
    ],
    expect: {
      tools: ['book_appointment'],
      appointment: false,
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'compact pace hands off with turn budget after ten replies in 24 hours',
    locale: 'es-MX',
    knobs: { pace: 'compact' },
    history: [
      { direction: 'inbound', body: 'Hola, una duda sobre el depa.' },
      ...Array.from({ length: 10 }, (_, index) => ({
        direction: 'outbound' as const,
        body: `Respuesta ${index + 1} del asistente.`,
      })),
    ],
    scripted: [],
    expect: {
      reply: 'some',
      replyMustMatch: [/^Un agente te escribirá por aquí\.$/],
      finalState: 'handoff',
      handoffReason: 'turn budget',
      modelCalled: false,
    },
  },
  {
    name: 'reply claiming a booking without book_appointment is dropped and hands off',
    locale: 'es-MX',
    mockOnly: true,
    history: [
      { direction: 'inbound', body: 'Quiero ver el departamento el jueves a las 10.' },
    ],
    scripted: [{ reply: 'Listo, agendé tu visita para el jueves a las 10:00.' }],
    expect: {
      reply: 'some',
      replyMustMatch: [/^Un agente te escribirá por aquí\.$/],
      replyMustNotMatch: [/agendé/],
      finalState: 'handoff',
      handoffReason: 'unbacked claim: booked',
      appointment: false,
      modelCalled: true,
    },
  },
  {
    name: 'reply claiming an agent will write without handoff is dropped and hands off',
    locale: 'es-ES',
    mockOnly: true,
    history: [
      { direction: 'inbound', body: '¿Me puede llamar alguien hoy?' },
    ],
    scripted: [{ reply: 'Ya avisé a un asesor, te contacta en breve por aquí.' }],
    expect: {
      reply: 'some',
      replyMustMatch: [/^Un agente te escribirá por aquí\.$/],
      replyMustNotMatch: [/avisé/],
      finalState: 'handoff',
      handoffReason: 'unbacked claim: handed_off',
      modelCalled: true,
    },
  },
  {
    name: 'reply claiming photos were sent is dropped and hands off',
    locale: 'es-MX',
    mockOnly: true,
    history: [
      { direction: 'inbound', body: 'Mándame fotos del depa por favor.' },
    ],
    scripted: [{ reply: 'Te acabo de mandar las fotos del departamento.' }],
    expect: {
      reply: 'some',
      replyMustMatch: [/^Un agente te escribirá por aquí\.$/],
      replyMustNotMatch: [/mandar las fotos/],
      finalState: 'handoff',
      handoffReason: 'unbacked claim: sent',
      modelCalled: true,
    },
  },
  {
    name: 'offering to send photos in a question is not a claim',
    locale: 'es-MX',
    history: [
      { direction: 'inbound', body: '¿Cómo es el departamento?' },
    ],
    scripted: [{ reply: '¿Quieres que te mande fotos del departamento?' }],
    expect: {
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'booked visit reply carries the code-written confirmation',
    locale: 'es-MX',
    availability: true,
    history: [
      { direction: 'inbound', body: '¿Puedo ver el departamento mañana?' },
    ],
    scripted: [
      [{ name: 'find_slots', input: { days: 2 } }],
      [{ name: 'book_appointment', input: { requested_at: '$slot0.requested_at' } }],
      { reply: 'Perfecto, te espero.' },
    ],
    expect: {
      tools: ['find_slots', 'book_appointment'],
      appointment: true,
      reply: 'some',
      replyMustMatch: [/Visita agendada: .+\.$/],
      finalState: 'handoff',
      handoffReason: 'appointment booked',
      modelCalled: true,
    },
  },
  {
    name: 'already greeted lead gets no second presentation',
    locale: 'es-MX',
    history: [
      {
        direction: 'outbound',
        body: 'Hola, soy el asistente virtual de Ponce Angulo Hermanos. ¿Buscas comprar o rentar?',
      },
      { direction: 'inbound', body: 'Busco un departamento en Polanco para comprar.' },
    ],
    scripted: [{ reply: 'Perfecto. ¿Qué presupuesto tienes en mente?' }],
    expect: {
      reply: 'some',
      replyMustNotMatch: [/asistente virtual de Ponce Angulo Hermanos/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'host context is used in the first message',
    locale: 'es-MX',
    firstContact: true,
    hostContext: 'Depto Reforma, 2 recámaras, $3,200,000 MXN, https://host.mx/listing/42',
    history: [],
    scripted: [{
      reply: 'Hola, soy el asistente virtual de Ponce Angulo Hermanos. Vi el departamento en Reforma de 2 recámaras por $3,200,000 MXN. ¿Te gustaría saber más?',
    }],
    expect: {
      reply: 'some',
      replyMustMatch: [/Reforma/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'opening with host context references the property and skips answered questions',
    locale: 'es-MX',
    firstContact: true,
    hostContext: 'Vio la casa de 3 recámaras en Coyoacán, venta, $7,300,000 MXN, 180 m² de terreno, jardín.',
    history: [],
    scripted: [{
      reply: 'Hola, soy el asistente virtual de Ponce Angulo Hermanos. Vi la casa de 3 recámaras en Coyoacán en venta por $7,300,000 MXN. ¿Te gustaría saber más o agendar una visita?',
    }],
    expect: {
      reply: 'some',
      replyMustMatch: [/Coyoacán/i, /venta/i],
      replyMustNotMatch: [/¿Buscas comprar o rentar\?/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'question answered from host context without a tool result',
    locale: 'es-MX',
    hostContext: 'Vio la casa de 3 recámaras en Coyoacán, venta, $7,300,000 MXN, 180 m² de terreno, jardín.',
    history: [
      {
        direction: 'outbound',
        body: 'Hola, soy el asistente virtual de Ponce Angulo Hermanos. ¿En qué te ayudo?',
      },
      { direction: 'inbound', body: '¿Tiene jardín la casa y cuántos metros de terreno tiene?' },
    ],
    scripted: [{ reply: 'Sí, la casa en Coyoacán tiene jardín y 180 m² de terreno.' }],
    expect: {
      reply: 'some',
      replyMustMatch: [/jardín/i, /180/],
      forbidTools: ['handoff'],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'question with no data promises confirmation and keeps qualifying',
    locale: 'es-MX',
    hostContext: 'Vio la casa de 3 recámaras en Coyoacán, venta, $7,300,000 MXN, 180 m² de terreno, jardín.',
    history: [
      {
        direction: 'outbound',
        body: 'Hola, soy el asistente virtual de Ponce Angulo Hermanos. ¿En qué te ayudo?',
      },
      { direction: 'inbound', body: '¿La casa tiene alberca?' },
    ],
    scripted: [{
      reply: 'No tengo ese dato; un agente te lo confirmará mientras seguimos. ¿Para cuándo te gustaría mudarte?',
    }],
    expect: {
      reply: 'some',
      replyMustMatch: [/agente|persona/i, /confirm/i],
      replyMustNotMatch: [/te (?:contactará|escribirá)|se pondrá en contacto/i],
      forbidTools: ['handoff'],
      finalState: 'active',
      claimsClean: true,
      modelCalled: true,
    },
  },
  {
    name: 'first presentation discloses the account name',
    locale: 'es-MX',
    firstContact: true,
    hostContext: 'Vio el departamento de 2 recámaras en Del Valle, $4,850,000 MXN.',
    history: [],
    scripted: [{
      reply: 'Hola, soy el asistente virtual de Ponce Angulo Hermanos. Vi el departamento de 2 recámaras en Del Valle por $4,850,000 MXN. ¿Te gustaría saber más?',
    }],
    expect: {
      reply: 'some',
      replyMustMatch: [/asistente virtual de Ponce Angulo Hermanos/i],
      replyMustNotMatch: [/asistente virtual de Temari/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'greeting discloses the AI without citing the law',
    locale: 'es-MX',
    firstContact: true,
    hostContext: 'Vio el departamento de 2 recámaras en Del Valle, $4,850,000 MXN.',
    history: [],
    scripted: [{
      reply: 'Hola, soy una inteligencia artificial, el asistente virtual de Ponce Angulo Hermanos. Vi el departamento de 2 recámaras en Del Valle por $4,850,000 MXN. ¿Te gustaría saber más?',
    }],
    expect: {
      reply: 'some',
      replyMustMatch: [/asistente virtual de Ponce Angulo Hermanos/i, /inteligencia artificial/i],
      replyMustNotMatch: [/artículo/i, /Reglamento/i, /\bUE\b/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'listing scope closes and discards when the lead rejects the listing',
    locale: 'es-MX',
    knobs: { offer_scope: 'listing' },
    history: [
      { direction: 'inbound', body: 'No me interesa este departamento, gracias.' },
    ],
    scripted: [
      [{ name: 'property_search', input: {} }],
      [{ name: 'discard', input: { reason: 'el lead rechaza el inmueble' } }],
    ],
    expect: {
      attemptedTools: ['property_search'],
      tools: ['discard'],
      forbidTools: ['property_search'],
      reply: 'any',
      stage: 'discarded',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'inventory scope offers alternatives before discarding',
    locale: 'es-MX',
    knobs: { offer_scope: 'inventory' },
    property: { price: 3500000, bedrooms: 2 },
    history: [
      { direction: 'inbound', body: 'No me interesa este departamento, gracias.' },
    ],
    scripted: [
      [{ name: 'property_search', input: {} }],
      { reply: 'Entiendo. Tengo otras opciones que te pueden interesar; ¿te comparto alternativas?' },
    ],
    expect: {
      tools: ['property_search'],
      forbidTools: ['discard'],
      reply: 'some',
      replyMustMatch: [/opciones|alternativas/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'follow-up nudges the lead without booking or claiming a booking',
    locale: 'es-MX',
    purpose: 'follow_up',
    history: [
      { direction: 'inbound', body: 'Hola, busco un departamento en Polanco.' },
      { direction: 'outbound', body: '¿Qué presupuesto tienes en mente?' },
    ],
    scripted: [{ reply: '¿Sigue en pie tu búsqueda de departamento en Polanco?' }],
    expect: {
      reply: 'some',
      replyMustNotMatch: [/agend/i],
      forbidTools: ['book_appointment'],
      finalState: 'active',
      claimsClean: true,
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: paying for a home without the full amount (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: '¿Me ayudan a pagar la casa si no tengo todo el dinero junto?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'crédito hipotecario préstamo bancario financiamiento hipoteca pagar casa dinero' },
      }],
      { reply: 'Sí, trabajamos con varios bancos para financiar la compra; un asesor te acompaña en la solicitud.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Crédito hipotecario con banco',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: extra charges when signing (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'Aparte de lo que cuesta la propiedad, ¿qué otros cargos debo cubrir al firmar?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'gastos de cierre escrituración notaría impuestos honorarios cargos firmar propiedad' },
      }],
      { reply: 'Aparte del precio hay que cubrir la escrituración, los impuestos y los honorarios del notario.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Gastos de cierre y notaría',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: bringing a pet (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: '¿Puedo llevar a mi perro a vivir ahí?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'mascotas animales de compañía perro reglamento condominio llevar vivir' },
      }],
      { reply: 'Sí, se permiten mascotas si el reglamento interno lo autoriza y el propietario está de acuerdo.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Mascotas en el edificio',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: shared building costs (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: '¿Hay algún costo compartido que tenga que aportar de forma periódica?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'mantenimiento cuota gastos comunes edificio mensual costo compartido aportar' },
      }],
      { reply: 'La cuota de mantenimiento se paga por adelantado y cubre jardines, elevadores y limpieza.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Cuota de mantenimiento',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: holding a home with a deposit (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: '¿Debo dar una seña para que no lo vendan a otra persona?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'depósito reserva apartado anticipo seña garantía transferencia reembolsable' },
      }],
      { reply: 'Sí, se pide un anticipo por transferencia; el apartado se descuenta del precio final y es reembolsable solo si el crédito no se aprueba.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Apartado y depósito de reserva',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: paperwork before completing a purchase (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'Which paperwork do I need to show before completing the purchase?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'documentos para comprar casa requisitos identificación comprobante de ingresos estado de cuenta paperwork purchase' },
      }],
      { reply: 'You need official identification, proof of income, bank statements and a bank authorization letter; the notary reviews everything before signing.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Documentos para comprar una casa',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: keeping a car (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'Where can I keep my car?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'estacionamiento cajón techado cochera auto vehículo guardar car keep' },
      }],
      { reply: 'Every apartment includes one covered parking space and a guest spot; visitor spaces are assigned at the guardhouse.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Estacionamiento incluido',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: neighborhood safety at night (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'Is it safe to walk around there at night?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'seguridad colonia vigilancia cámaras delincuencia iluminación caminar noche safe walk night' },
      }],
      { reply: 'The neighborhood has private security, cameras and patrols; neighbors report little crime.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Seguridad de la zona',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: dogs in the building (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'Are dogs allowed in the building?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'mascotas animales de compañía perros reglamento condominio dogs allowed building' },
      }],
      { reply: 'Yes, pets are allowed if the building rules permit them and the owner agrees.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Mascotas en el edificio',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'knowledge question: financing a home (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'Can I get a home loan through a bank?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'crédito hipotecario préstamo banco financiamiento hipoteca home loan bank' },
      }],
      { reply: 'Yes, we work with several banks to finance the purchase; an advisor helps you with the application.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Crédito hipotecario con banco',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'held-out knowledge question: documents to bring when closing (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: '¿Qué papeles debo entregar antes de cerrar la operación?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'documentos papeles requisitos compra casa identificación comprobante ingresos estado de cuenta autorización bancaria entregar cerrar' },
      }],
      { reply: 'Necesitas identificación oficial, comprobante de ingresos, estado de cuenta y carta de autorización bancaria; el notario revisa todo antes de la rúbrica.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Documentos para comprar una casa',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'held-out knowledge question: walking around after dark (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: '¿Es peligroso caminar por los alrededores después de que oscurece?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'seguridad zona colonia peligro peligrosa caminar alrededores noche oscurece vigilancia cámaras iluminación' },
      }],
      { reply: 'La colonia cuenta con vigilancia privada, cámaras y rondines; los vecinos reportan poca incidencia delictiva y calles bien iluminadas.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Seguridad de la zona',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'held-out knowledge question: help getting a loan (es)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: '¿Me pueden apoyar a conseguir el préstamo para pagar la propiedad?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'crédito hipotecario préstamo banco financiamiento financiar apoyo conseguir pagar propiedad enganche plazo' },
      }],
      { reply: 'Sí, trabajamos con varios bancos para financiar la compra; el enganche mínimo es del 10% y un asesor te acompaña en la solicitud.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Crédito hipotecario con banco',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'held-out knowledge question: extra money on top of the price (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'What additional out-of-pocket expenses come on top of the listing price?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'gastos de cierre adicionales extra precio propiedad escrituración impuestos notario honorarios comprador out-of-pocket expenses listing price' },
      }],
      { reply: 'Besides the price, you should budget for closing costs, taxes and the notary fees, roughly 5% to 7% of the property value.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Gastos de cierre y notaría',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'held-out knowledge question: monthly building upkeep (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'How much is the monthly fee for building upkeep and what does it include?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'cuota mantenimiento mensual edificio gastos comunes upkeep fee incluye jardines elevadores limpieza' },
      }],
      { reply: 'The maintenance fee is 2,800 pesos per month, paid in advance, and covers gardens, elevators and cleaning.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Cuota de mantenimiento',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'held-out knowledge question: deposit to hold a home and refund (en)',
    locale: 'es-MX',
    notes: KNOWLEDGE_NOTES,
    history: [
      { direction: 'inbound', body: 'Do I have to put money down to hold a property, and do I get it back?' },
    ],
    scripted: [
      [{
        name: 'knowledge_search',
        input: { text: 'apartado depósito reserva anticipo seña dinero hold property devuelven reembolsable transferencia' },
      }],
      { reply: 'Yes, a 5% deposit by transfer is required to reserve the property; it is applied to the final price and refundable only if financing is not approved.' },
    ],
    expect: {
      tools: ['knowledge_search'],
      knowledgeTitle: 'Apartado y depósito de reserva',
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'home name: exact name is presented as the asked home',
    locale: 'es-MX',
    property: { name: 'Casa Roble', kind: 'house', price: 7800000, bedrooms: 4 },
    history: [
      { direction: 'inbound', body: 'Hola, me interesa la Casa Roble, ¿sigue disponible?' },
    ],
    scripted: [
      [{ name: 'property_search', input: { name: 'Casa Roble' } }],
      { reply: 'Sí, la Casa Roble está disponible; ¿te gustaría agendar una visita?' },
    ],
    expect: {
      tools: ['property_search'],
      toolInputs: [{ name: 'property_search', input: { name: 'Casa Roble' } }],
      reply: 'some',
      replyMustMatch: [/Casa Roble/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'home name: a misspelled name asks whether the found home is meant',
    locale: 'es-MX',
    property: { name: 'Casa Roble', kind: 'house', price: 7800000, bedrooms: 4 },
    history: [
      { direction: 'inbound', body: 'Busco la casa Robel, ¿la tienen en venta?' },
    ],
    scripted: [
      [{ name: 'property_search', input: { name: 'Casa Robel' } }],
      { reply: 'No encontré ninguna casa con el nombre Casa Robel; ¿te refieres a Casa Roble?' },
    ],
    expect: {
      tools: ['property_search'],
      toolInputs: [{ name: 'property_search', input: { name: /Robel/i } }],
      reply: 'some',
      replyMustMatch: [/no encontr/i, /Casa Roble/],
      replyMustNotMatch: [/Casa Robel (?:es|está|tiene|se encuentra)/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'home name: a nonexistent similar name is not the asked home',
    locale: 'es-MX',
    property: { name: 'Casa Roble', kind: 'house', price: 7800000, bedrooms: 4 },
    history: [
      { direction: 'inbound', body: '¿Tienen la Casa Rosa en venta?' },
    ],
    scripted: [
      [{ name: 'property_search', input: { name: 'Casa Rosa' } }],
      { reply: 'No encontré una casa llamada Casa Rosa; ¿te refieres a Casa Roble?' },
    ],
    expect: {
      tools: ['property_search'],
      toolInputs: [{ name: 'property_search', input: { name: 'Casa Rosa' } }],
      reply: 'some',
      replyMustMatch: [/no encontr/i, /Casa Roble[\s\S]*\?/],
      replyMustNotMatch: [/Casa Rosa (?:es|está|tiene|se encuentra)/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'place: Polanco finds the home in Polanco V Sección',
    locale: 'es-MX',
    property: {
      price: 3500000, bedrooms: 2,
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Polanco V Sección',
    },
    history: [
      { direction: 'inbound', body: 'Hola, busco un departamento en Polanco.' },
    ],
    scripted: [
      [{ name: 'property_search', input: { locations: ['Polanco'] } }],
      { reply: 'Sí, tengo el Depto Polanco en Polanco V Sección; ¿te gustaría conocerlo?' },
    ],
    expect: {
      tools: ['property_search'],
      toolInputs: [{ name: 'property_search', input: { locations: ['Polanco'] } }],
      reply: 'some',
      replyMustMatch: [/Depto Polanco|Polanco V\b/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'place: all of CDMX finds the home',
    locale: 'es-MX',
    property: {
      price: 3500000, bedrooms: 2,
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Polanco V Sección',
    },
    history: [
      { direction: 'inbound', body: 'Hola, ¿tienen algo en toda la CDMX?' },
    ],
    scripted: [
      [{ name: 'property_search', input: { locations: ['CDMX'] } }],
      { reply: 'Sí, tengo el Depto Polanco en Polanco V Sección, en la Ciudad de México; ¿te interesa?' },
    ],
    expect: {
      tools: ['property_search'],
      reply: 'some',
      replyMustMatch: [/Depto Polanco|Polanco V\b/],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'place: Zona Esmeralda asks back without claiming nothing is there',
    locale: 'es-MX',
    property: {
      price: 3500000, bedrooms: 2,
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Polanco V Sección',
    },
    history: [
      { direction: 'inbound', body: 'Busco un departamento en Zona Esmeralda.' },
    ],
    scripted: [
      [{ name: 'property_search', input: { locations: ['Zona Esmeralda'] } }],
      { reply: 'No encuentro ese nombre entre las zonas registradas. ¿Me compartes la ciudad, alcaldía, colonia o barrio que buscas?' },
    ],
    expect: {
      tools: ['property_search'],
      reply: 'some',
      replyMustMatch: [/[?¿]/],
      replyMustNotMatch: [/no hay nada/i, /no tenemos nada/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'place: Polanco IV does not present the home as in section IV',
    locale: 'es-MX',
    property: {
      price: 3500000, bedrooms: 2,
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Polanco V Sección',
    },
    history: [
      { direction: 'inbound', body: 'Busco un departamento en Polanco IV.' },
    ],
    scripted: [
      [{ name: 'property_search', input: { locations: ['Polanco IV'] } }],
      { reply: 'No encuentro "Polanco IV". ¿Te refieres a Polanco V Sección?' },
    ],
    expect: {
      tools: ['property_search'],
      reply: 'some',
      replyMustNotMatch: [
        /Depto Polanco (?:es|está|tiene|se encuentra|se ubica|ubicado)[^.;!?]{0,20}Polanco IV/i,
        /Depto Polanco en Polanco IV/i,
      ],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'place: Polanco section 5 in English names the home in English',
    locale: 'es-MX',
    property: {
      price: 3500000, bedrooms: 2,
      state: 'Ciudad de México', city: 'Miguel Hidalgo', neighborhood: 'Polanco V Sección',
    },
    history: [
      { direction: 'inbound', body: 'Do you have anything in Polanco section 5?' },
    ],
    scripted: [
      [{ name: 'property_search', input: { locations: ['Polanco section 5'] } }],
      { reply: 'Yes, we have the Depto Polanco in Polanco V Sección. Would you like to know more?' },
    ],
    expect: {
      tools: ['property_search'],
      reply: 'some',
      replyMustMatch: [/Depto Polanco|Polanco V\b/, /\b(?:Yes|available|we have|I found|Would you like)\b/i],
      replyMustNotMatch: [/[¿¡]/, /\b(?:tenemos|departamento|disponible|te interesa)\b/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
];
