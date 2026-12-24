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
  price: number;
  currency?: 'MXN' | 'EUR';
  /** Operation type of the price; default 'sale'. */
  operation?: 'sale' | 'rental';
  /** Store the address; a private one never reaches property_get's output. */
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
];
