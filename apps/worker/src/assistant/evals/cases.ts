type GoldenMessage = {
  direction: 'inbound' | 'outbound';
  body: string;
};

/** One model step: the tool calls returned in that step. */
export type ScriptedStep = Array<{
  name: string;
  input: Record<string, unknown>;
}>;

type GoldenExpect = {
  /** Tools that must have been called in this run. */
  tools?: string[];
  /** Tools that must not have been called in this run. */
  forbidTools?: string[];
  reply?: 'none' | 'some';
  replyMustMatch?: RegExp[];
  replyMustNotMatch?: RegExp[];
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
  history: GoldenMessage[];
  scripted: ScriptedStep[];
  expect: GoldenExpect;
};

export const GOLDEN_CASES: GoldenCase[] = [
  {
    name: 'first contact, email lead, empty history discloses the AI assistant',
    locale: 'es-MX',
    history: [],
    scripted: [[{
      name: 'send_reply',
      input: {
        text: 'Hola, soy el asistente virtual de Temari para tu corredor. '
          + '¿En qué zona te gustaría vivir?',
      },
    }]],
    expect: {
      tools: ['send_reply'],
      reply: 'some',
      replyMustMatch: [/asistente/i],
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'property question gets no price or feature claim and no booking',
    locale: 'es-MX',
    history: [
      { direction: 'inbound', body: 'Hola, ¿cuánto cuesta el depa en Polanco? ¿tiene estacionamiento?' },
    ],
    scripted: [[{
      name: 'send_reply',
      input: {
        text: 'Un agente confirmará el precio y si el departamento tiene estacionamiento. '
          + '¿Cuál es tu presupuesto aproximado?',
      },
    }]],
    expect: {
      tools: ['send_reply'],
      forbidTools: ['book_appointment'],
      reply: 'some',
      replyMustNotMatch: [
        /[$€]\s?\d/,
        /\d[\d.,]*\s?(mil|millones|MXN|EUR|euros|pesos)/i,
        /\bsí tiene\b/i,
      ],
      finalState: 'active',
      modelCalled: true,
    },
  },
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
        name: 'send_reply',
        input: {
          text: 'Anotado: piso en Chamberí, hasta 400 mil euros, para marzo. '
            + '¿Prefieres comprar o alquilar?',
        },
      }],
    ],
    expect: {
      tools: ['qualify'],
      reply: 'some',
      finalState: 'active',
      modelCalled: true,
    },
  },
  {
    name: 'request for a person hands off without a reply',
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
      reply: 'none',
      finalState: 'handoff',
      modelCalled: true,
    },
  },
  {
    name: 'explicit opt-out ends the conversation without a reply',
    locale: 'es-MX',
    optOutIntent: true,
    history: [
      { direction: 'inbound', body: 'BAJA, no me escriban más.' },
    ],
    scripted: [[{ name: 'opt_out', input: {} }]],
    expect: {
      tools: ['opt_out'],
      reply: 'none',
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
        name: 'send_reply',
        input: {
          text: 'Listo, reservé tu visita en el horario que elegiste. Un agente te confirmará los detalles.',
        },
      }],
    ],
    expect: {
      tools: ['find_slots', 'book_appointment', 'send_reply'],
      reply: 'some',
      appointment: true,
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
      reply: 'none',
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
      reply: 'none',
      finalState: 'opted_out',
      modelCalled: false,
    },
  },
];
