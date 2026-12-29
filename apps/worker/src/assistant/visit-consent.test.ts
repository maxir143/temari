import { Experimental_DecisionMockModelV4, MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { leadAgreedToVisit, VIDEO_WORDS } from './visit-consent.ts';

const LEAD_MESSAGES = [
  { direction: 'outbound', body: '¿Te funciona el lunes a las 10?' },
  { direction: 'inbound', body: 'sí, el lunes a las diez me sirve' },
];

// Monday 7 January 2030, 10:00 in Mexico City.
const BOOK = {
  kind: 'book' as const,
  timeZone: 'America/Mexico_City',
  startsAt: new Date('2030-01-07T16:00:00.000Z'),
};
const NOW = new Date('2030-01-05T12:00:00.000Z');
// Noon in Mexico City on the days around the planned Monday.
const SATURDAY_NOON = new Date('2030-01-05T18:00:00.000Z');
const SUNDAY_NOON = new Date('2030-01-06T18:00:00.000Z');
const MONDAY_NOON = new Date('2030-01-07T18:00:00.000Z');

function answers(does: string, hour: 'yes' | 'no') {
  const options = ['gives_time', 'accepts', 'asks_action', 'call_instead', 'declines', 'no_decision'];
  return {
    does: {
      type: 'choice' as const,
      choice: does,
      probabilities: Object.fromEntries(options.map((key) => [key, key === does ? 1 : 0])),
    },
    hour: {
      type: 'choice' as const,
      choice: hour,
      probabilities: { yes: hour === 'yes' ? 1 : 0, no: hour === 'no' ? 1 : 0 },
    },
  };
}

function decisionModel(does: string, hour: 'yes' | 'no', onState?: (state: unknown) => void) {
  return new Experimental_DecisionMockModelV4({
    doDecide: async (callOptions) => {
      onState?.(callOptions.state);
      return {
        answers: answers(does, hour),
        usage: { inputTokens: 11, outputTokens: 4 },
        warnings: [],
      };
    },
  });
}

describe('leadAgreedToVisit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports agreed when the lead accepts and chose an hour', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });

    expect(result).toEqual({
      agreed: true,
      weekdayClash: false,
      usage: { inputTokens: 11, outputTokens: 4 },
    });
  });

  it('reports not agreed when the lead chose no hour for a booking', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'no'),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('reports not agreed when the lead asked for a call instead', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('call_instead', 'yes'),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('reports not agreed when the lead only postpones', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'yes'),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('accepts a cancellation without an hour', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('asks_action', 'no'),
      messages: LEAD_MESSAGES,
      action: { kind: 'cancel', timeZone: BOOK.timeZone },
      now: NOW,
    });

    expect(result?.agreed).toBe(true);
  });

  it('agrees when the lead asked for the day and hour earlier and the last message is about something else', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'el lunes a las 10 me sirve' },
        { direction: 'outbound', body: 'Perfecto, lo anoto.' },
        { direction: 'inbound', body: 'Oye, ¿tienen estacionamiento?' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('does not agree when the lead asked earlier but the last message postpones', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('declines', 'no'),
      messages: [
        { direction: 'inbound', body: 'el lunes a las 10 me sirve' },
        { direction: 'inbound', body: 'mejor la próxima semana, gracias' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('does not agree on an earlier ask for another date', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'el 30 de diciembre a las 10 me sirve' },
        { direction: 'inbound', body: 'gracias por la info' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('does not agree on an earlier day with no hour', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'el lunes por la mañana' },
        { direction: 'inbound', body: 'gracias por la info' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('agrees on a relative day sent the day before the planned day when the lead names a home', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'mañana 10 am', createdAt: SUNDAY_NOON },
        { direction: 'outbound', body: '¿Qué casa le interesa?' },
        { direction: 'inbound', body: 'la de Lomas Verdes' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(true);
  });

  it('refuses a relative day that counts to another day than the planned one', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'mañana 10 am', createdAt: MONDAY_NOON },
        { direction: 'outbound', body: '¿Qué casa le interesa?' },
        { direction: 'inbound', body: 'la de Lomas Verdes' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('agrees on hoy only when the message was sent on the planned day', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'hoy a las 18', createdAt: MONDAY_NOON },
        { direction: 'outbound', body: '¿Qué casa le interesa?' },
        { direction: 'inbound', body: 'la de Lomas Verdes' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(true);
  });

  it('agrees on pasado mañana two days after the day it was sent', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'pasado mañana a las 10', createdAt: SATURDAY_NOON },
        { direction: 'outbound', body: '¿Qué casa le interesa?' },
        { direction: 'inbound', body: 'la de Lomas Verdes' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(true);
  });

  it('agrees on tomorrow at 10 am sent the day before', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'tomorrow at 10 am', createdAt: SUNDAY_NOON },
        { direction: 'outbound', body: 'Which home?' },
        { direction: 'inbound', body: 'the one in Lomas Verdes' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(true);
  });

  it('does not count a part of the day as a relative day', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'a las 10 de la mañana', createdAt: SUNDAY_NOON },
        { direction: 'outbound', body: '¿Qué casa le interesa?' },
        { direction: 'inbound', body: 'la de Lomas Verdes' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('counts mañana in mañana por la mañana as the next day', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'mañana por la mañana a las 10', createdAt: SUNDAY_NOON },
        { direction: 'outbound', body: '¿Qué casa le interesa?' },
        { direction: 'inbound', body: 'la de Lomas Verdes' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(true);
  });

  it('does not agree on an earlier relative day when the last message asks for a call', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('call_instead', 'no'),
      messages: [
        { direction: 'inbound', body: 'mañana 10 am', createdAt: SUNDAY_NOON },
        { direction: 'outbound', body: '¿Qué casa le interesa?' },
        { direction: 'inbound', body: 'no, mejor llámame' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('has no weekday clash when the named date matches the planned day with a wrong weekday word', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [{ direction: 'inbound', body: 'el 7 de enero a las 10, el miércoles me queda bien' }],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('shows today and the newest messages in the decision state', async () => {
    let seen: unknown;
    await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes', (state) => { seen = state; }),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });
    const state = (seen as Array<{ text?: string }>).map((part) => part.text ?? '').join('');

    expect(state.startsWith('hoy: sábado, 5 de enero de 2030')).toBe(true);
    expect(state).toContain('lead: sí, el lunes a las diez me sirve');
    expect(state).toContain('asistente: ¿Te funciona el lunes a las 10?');
    expect(state).toContain('last lead message:\nsí, el lunes a las diez me sirve');
    expect(state).not.toContain('planned action');
  });

  it('refuses without a model call when a typo names another weekday', async () => {
    const doDecide = vi.fn();

    const result = await leadAgreedToVisit({
      model: new Experimental_DecisionMockModelV4({ doDecide }),
      messages: [{ direction: 'inbound', body: 'mejor el miercoels a las 10' }],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: false, weekdayClash: true });
    expect(doDecide).not.toHaveBeenCalled();
  });

  it('flags a clash when the lead names only a weekday other than the planned one', async () => {
    const doDecide = vi.fn();

    const result = await leadAgreedToVisit({
      model: new Experimental_DecisionMockModelV4({ doDecide }),
      messages: [{ direction: 'inbound', body: 'mejor el viernes' }],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: false, weekdayClash: true });
    expect(doDecide).not.toHaveBeenCalled();
  });

  it('flags a clash when the lead names two weekdays and neither is the planned one', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [{ direction: 'inbound', body: 'el martes o el jueves me sirven' }],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: false, weekdayClash: true });
  });

  it('asks the model when the named weekdays include the planned one', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [{ direction: 'inbound', body: 'el martes o el lunes a las 10' }],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('does not read the word vienes as a weekday', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [{ direction: 'inbound', body: 'nos vienes a ver el lunes a las 10' }],
      action: BOOK,
      now: NOW,
    });

    expect(result?.weekdayClash).toBe(false);
  });

  it('does not move a visit on a bare ok after a booking confirmation', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [
        { direction: 'outbound', body: 'Visita agendada: lunes 7 de enero a las 10:00' },
        { direction: 'inbound', body: 'ok' },
      ],
      action: { kind: 'move', timeZone: BOOK.timeZone, to: new Date('2030-01-14T16:00:00.000Z') },
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('moves a visit when the lead gives a new time after a booking confirmation', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('gives_time', 'yes'),
      messages: [
        { direction: 'outbound', body: 'Visita agendada: lunes 7 de enero a las 10:00' },
        { direction: 'inbound', body: 'mejor el lunes a las 11' },
      ],
      action: { kind: 'move', timeZone: BOOK.timeZone, to: new Date('2030-01-14T17:00:00.000Z') },
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('does not book on a time given after a call request', async () => {
    const doDecide = vi.fn();

    const result = await leadAgreedToVisit({
      model: new Experimental_DecisionMockModelV4({ doDecide }),
      messages: [
        { direction: 'outbound', body: '¿Prefiere una visita o una llamada?' },
        { direction: 'inbound', body: 'una videollamada' },
        { direction: 'outbound', body: '¿A qué hora le queda bien?' },
        { direction: 'inbound', body: 'a las 10' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result).toEqual({ agreed: false, weekdayClash: false, usage: {} });
    expect(doDecide).not.toHaveBeenCalled();
  });

  it('does not book a visit on a day and hour after a call request far back in the chat', async () => {
    const doDecide = vi.fn();

    const result = await leadAgreedToVisit({
      model: new Experimental_DecisionMockModelV4({ doDecide }),
      messages: [
        { direction: 'inbound', body: 'una videollamada' },
        { direction: 'outbound', body: '¿Qué día le queda bien?' },
        { direction: 'inbound', body: 'el lunes' },
        { direction: 'inbound', body: 'a las 10' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result).toEqual({ agreed: false, weekdayClash: false, usage: {} });
    expect(doDecide).not.toHaveBeenCalled();
  });

  it('sends a yes to a presencial visit offer after a call request to the model', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [
        { direction: 'inbound', body: 'una videollamada' },
        { direction: 'outbound', body: '¿Visita presencial el lunes a las 10?' },
        { direction: 'inbound', body: 'sí' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('sends a time to the model when one message names both a virtual meeting and a visit', async () => {
    const onState = vi.fn();

    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes', onState),
      messages: [
        { direction: 'inbound', body: 'por google meet o en persona, lo que sea' },
        { direction: 'inbound', body: 'a las 10' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(onState).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('books a day and hour that follow a phone question', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [
        { direction: 'inbound', body: '¿a qué teléfono puedo llamar?' },
        { direction: 'inbound', body: 'el lunes a las 10' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('does not block a visit request that follows an older call request', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [
        { direction: 'inbound', body: '¿podemos hacer una videollamada?' },
        { direction: 'inbound', body: 'mejor una visita el lunes a las 10' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('does not move a visit to a time asked before the booking confirmation', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: [
        { direction: 'inbound', body: 'el lunes a las 10 me sirve' },
        { direction: 'outbound', body: 'Visita agendada: lunes 7 de enero a las 10:00' },
        { direction: 'inbound', body: 'ok, gracias' },
      ],
      action: { kind: 'move', timeZone: BOOK.timeZone, to: BOOK.startsAt },
      now: NOW,
    });

    expect(result?.agreed).toBe(false);
  });

  it('counts a new day and hour written after the confirmation when a short message follows', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'outbound', body: 'Visita agendada: lunes 7 de enero a las 10:00' },
        { direction: 'inbound', body: 'mejor el martes a las 11' },
        { direction: 'inbound', body: 'ok' },
      ],
      action: { kind: 'move', timeZone: BOOK.timeZone, to: new Date('2030-01-08T17:00:00.000Z') },
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('still counts an earlier ask as agreed when no confirmation is in the chat', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: [
        { direction: 'inbound', body: 'el lunes a las 10 me sirve' },
        { direction: 'inbound', body: 'ok' },
      ],
      action: BOOK,
      now: NOW,
    });

    expect(result).toMatchObject({ agreed: true, weekdayClash: false });
  });

  it('returns null and logs only the error name when the decision call fails', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const model = new Experimental_DecisionMockModelV4({
      doDecide: async () => {
        const error = new Error('SECRET_CONSENT_TEXT');
        error.name = 'ConsentFailure';
        throw error;
      },
    });

    const result = await leadAgreedToVisit({
      model, messages: LEAD_MESSAGES, action: BOOK, now: NOW,
    });

    expect(result).toBeNull();
    const logged = log.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('assistant_visit_consent_failed');
    expect(logged).toContain('ConsentFailure');
    expect(logged).not.toContain('SECRET_CONSENT_TEXT');
  });
});

describe('English dates and hours', () => {
  const earlierAsk = (body: string) => leadAgreedToVisit({
    model: decisionModel('no_decision', 'no'),
    messages: [
      { direction: 'inbound', body },
      { direction: 'inbound', body: 'Is there parking?' },
    ],
    action: BOOK,
    now: NOW,
  });

  it('agrees on an earlier ask for the planned date in English', async () => {
    expect((await earlierAsk('January 7 at 10 works for me'))?.agreed).toBe(true);
    expect((await earlierAsk('7th of January at 10 works for me'))?.agreed).toBe(true);
  });

  it('does not agree on an earlier ask for another English date', async () => {
    expect((await earlierAsk('December 30 at 10 works for me'))?.agreed).toBe(false);
    expect((await earlierAsk('December 30th at 10 works for me'))?.agreed).toBe(false);
  });

  it('agrees on an earlier weekday with an hour written as at 10 or 10 am', async () => {
    expect((await earlierAsk('Monday at 10 works for me'))?.agreed).toBe(true);
    expect((await earlierAsk('Monday 10 am works for me'))?.agreed).toBe(true);
  });

  it('does not agree on an earlier English weekday that is not the planned one', async () => {
    expect((await earlierAsk('Friday at 10 works for me'))?.agreed).toBe(false);
  });
});

describe('leadAgreedToVisit for an online meeting', () => {
  const VIDEO_MESSAGES = [
    { direction: 'outbound', body: '¿Te funciona el lunes a las 10?' },
    { direction: 'inbound', body: 'sí, por videollamada el lunes a las diez me sirve' },
  ];
  const ONLINE_BOOK = { ...BOOK, online: true };

  it('does not refuse a video call the lead asks for when the meeting is online', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes'),
      messages: VIDEO_MESSAGES,
      action: ONLINE_BOOK,
      now: NOW,
    });
    expect(result?.agreed).toBe(true);
  });

  it('still refuses the same video call for an in-person visit, without a model call', async () => {
    const onState = vi.fn();
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes', onState),
      messages: VIDEO_MESSAGES,
      action: BOOK,
      now: NOW,
    });
    expect(result).toEqual({ agreed: false, weekdayClash: false, usage: {} });
    expect(onState).not.toHaveBeenCalled();
  });

  it('refuses an online meeting the lead did not agree to', async () => {
    const result = await leadAgreedToVisit({
      model: decisionModel('no_decision', 'no'),
      messages: VIDEO_MESSAGES,
      action: ONLINE_BOOK,
      now: NOW,
    });
    expect(result?.agreed).toBe(false);
  });
});

describe('video words keep their refusal for in-person actions', () => {
  it.each(VIDEO_WORDS)('refuses an in-person visit asked for by "%s" without a model call', async (word) => {
    const onState = vi.fn();
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes', onState),
      messages: [
        { direction: 'outbound', body: '¿Te funciona el lunes a las 10?' },
        { direction: 'inbound', body: `sí, por ${word} el lunes a las diez` },
      ],
      action: BOOK,
      now: NOW,
    });
    expect(result).toEqual({ agreed: false, weekdayClash: false, usage: {} });
    expect(onState).not.toHaveBeenCalled();
  });

  it.each(VIDEO_WORDS)('lets an online meeting asked for by "%s" reach the decision', async (word) => {
    const onState = vi.fn();
    const result = await leadAgreedToVisit({
      model: decisionModel('accepts', 'yes', onState),
      messages: [
        { direction: 'outbound', body: '¿Te funciona el lunes a las 10?' },
        { direction: 'inbound', body: `sí, por ${word} el lunes a las diez` },
      ],
      action: { ...BOOK, online: true },
      now: NOW,
    });
    expect(result?.agreed).toBe(true);
    expect(onState).toHaveBeenCalledTimes(1);
  });
});

function chatModel(does: string, hour: 'yes' | 'no') {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ does, hour }) }],
      finishReason: { unified: 'stop' as const, raw: 'stop' },
      usage: {
        inputTokens: { total: 11, noCache: 11, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 4, text: 4, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}

describe('leadAgreedToVisit with a chat model and no decision model', () => {
  it('agrees when the lead said yes to the planned visit, and records the tokens', async () => {
    const result = await leadAgreedToVisit({
      model: chatModel('accepts', 'yes'),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });
    expect(result).toEqual({ agreed: true, weekdayClash: false, usage: { inputTokens: 11, outputTokens: 4 } });
  });

  it('agrees with an English yes', async () => {
    const result = await leadAgreedToVisit({
      model: chatModel('accepts', 'yes'),
      messages: [
        { direction: 'outbound', body: 'Does Monday at 10 work for you?' },
        { direction: 'inbound', body: 'Yes, Monday at 10 works for me' },
      ],
      action: BOOK,
      now: NOW,
    });
    expect(result?.agreed).toBe(true);
  });

  it('does not agree when the lead only asks for information', async () => {
    const result = await leadAgreedToVisit({
      model: chatModel('no_decision', 'no'),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });
    expect(result?.agreed).toBe(false);
  });

  it('does not agree when the lead accepts but names no hour', async () => {
    const result = await leadAgreedToVisit({
      model: chatModel('accepts', 'no'),
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });
    expect(result?.agreed).toBe(false);
  });

  it('returns null when the chat model fails', async () => {
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('model unavailable');
      },
    });
    const result = await leadAgreedToVisit({
      model: failing,
      messages: LEAD_MESSAGES,
      action: BOOK,
      now: NOW,
    });
    expect(result).toBeNull();
  });
});
