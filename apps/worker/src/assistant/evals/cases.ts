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
