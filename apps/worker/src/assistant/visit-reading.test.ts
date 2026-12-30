import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { readVisitMessage, type VisitReading } from './visit-reading.ts';

const SECRET = 'SECRET LEAD PHRASE';

function reading(overrides: Partial<VisitReading> = {}): VisitReading {
  return {
    intent: 'proposes_time',
    mode: 'visit',
    day_kind: 'weekday',
    weekday: 'friday',
    next_weekday_said: false,
    day_number: null,
    day_number_to: null,
    month: null,
    month_to: null,
    day_limit: 'exact',
    hour: 5,
    hour_to: null,
    minute: 30,
    meridiem: 'pm',
    day_part: 'none',
    time_is_limit: 'exact',
    offer_index: null,
    several_times: false,
    other_timezone: false,
    ...overrides,
  };
}

function objectStep(value: VisitReading) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: {
      inputTokens: { total: 21, noCache: 21, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 7, text: 7, reasoning: 0 },
    },
    warnings: [],
  };
}

function promptText(prompt: unknown): string {
  if (!Array.isArray(prompt)) return '';
  return prompt
    .flatMap((message) => {
      const content = (message as { content?: unknown }).content;
      if (typeof content === 'string') return [content];
      return Array.isArray(content) ? content : [];
    })
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part === null || typeof part !== 'object') return '';
      if ((part as { type?: string }).type !== 'text') return '';
      return String((part as { text?: unknown }).text ?? '');
    })
    .filter((text) => text.length > 0)
    .join('\n');
}

describe('readVisitMessage', () => {
  it('returns the copied reading and usage', async () => {
    const value = reading();
    const model = new MockLanguageModelV4({
      doGenerate: async () => objectStep(value),
    });

    const result = await readVisitMessage({
      model,
      messages: [
        { direction: 'inbound', body: 'hola' },
        { direction: 'outbound', body: '¿qué día te queda?' },
        { direction: 'inbound', body: 'el viernes a las 5 y media de la tarde' },
      ],
    });

    expect(result).toEqual({
      reading: value,
      usage: { inputTokens: 21, outputTokens: 7 },
    });
  });

  it('accepts the copy-only fields for calls, booked mentions and ranges', async () => {
    const value = reading({
      intent: 'mentions_booked',
      mode: 'call',
      day_kind: 'date',
      weekday: null,
      day_number: 20,
      day_number_to: 22,
      hour: 3,
      hour_to: 5,
      meridiem: 'none',
      several_times: true,
      other_timezone: true,
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => objectStep(value),
    });

    const result = await readVisitMessage({
      model,
      messages: [{
        direction: 'inbound',
        body: 'del 20 al 22 entre las 3 y las 5, hora de Madrid, o el jueves a la misma hora',
      }],
    });

    expect(result?.reading).toEqual(value);
  });

  it('copies a limit after a weekday and a date', async () => {
    const value = reading({
      day_kind: 'weekday',
      weekday: 'monday',
      day_number: 28,
      month: 12,
      day_limit: 'after',
      hour: null,
      minute: null,
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => objectStep(value),
    });

    const result = await readVisitMessage({
      model,
      messages: [{
        direction: 'inbound',
        body: 'el lunes posterior al 28 de diciembre',
      }],
    });

    expect(result?.reading).toEqual(value);
  });

  it.each(['next_weekend', 'weekdays'] as const)('copies %s as a day kind', async (dayKind) => {
    const value = reading({
      day_kind: dayKind,
      weekday: null,
      hour: null,
      minute: null,
      meridiem: 'none',
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => objectStep(value),
    });

    const result = await readVisitMessage({
      model,
      messages: [{
        direction: 'inbound',
        body: dayKind === 'weekdays' ? 'entre semana por la tarde' : 'el próximo fin de semana',
      }],
    });

    expect(result?.reading).toEqual(value);
  });

  it('sends the last 12 messages plus the last lead message on its own', async () => {
    const messages = Array.from({ length: 14 }, (_, index) => ({
      direction: index % 2 === 0 ? 'outbound' : 'inbound',
      body: `body-${String(index).padStart(2, '0')}`,
    }));
    let captured: unknown;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        captured = options.prompt;
        return objectStep(reading());
      },
    });

    await readVisitMessage({ model, messages });

    const text = promptText(captured);
    expect(text).not.toContain('body-00');
    expect(text).not.toContain('body-01');
    expect(text).toContain('lead: body-13');
    expect(text).toContain('asistente: body-12');
    expect(text.split('body-13')).toHaveLength(3);
  });

  it('tells the model how to copy numbers and fields', async () => {
    let captured: unknown;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        captured = options.prompt;
        return objectStep(reading());
      },
    });

    await readVisitMessage({
      model,
      messages: [{ direction: 'inbound', body: 'el viernes 20 a las 4' }],
    });

    const system = promptText(captured);
    expect(system).toContain('the day of the month, not an hour');
    expect(system).toContain('offer_index only for an ordinal or a position word');
    expect(system).toContain('"about", "around", "tipo", "como a las" or "sobre las" is an hour and offer_index stays null');
    expect(system).toContain('never weekend');
    expect(system).toContain('meridiem only when it is written');
    expect(system).toContain('mentions_booked');
    expect(system).toContain('day_limit is from');
    expect(system).toContain('day_limit after');
    expect(system).toContain('other_timezone');
    expect(system).toContain('next_weekend');
    expect(system).toContain('weekdays');
    expect(system).toContain('next_week');
  });

  it('copies next_week_weekend and a range of hours as one reading', async () => {
    const value = reading({
      day_kind: 'next_week_weekend',
      weekday: null,
      hour: 10,
      hour_to: 12,
      minute: null,
      meridiem: 'am',
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => objectStep(value),
    });

    const result = await readVisitMessage({
      model,
      messages: [{ direction: 'inbound', body: 'la otra semana el fin de semana entre 10 am y 12' }],
    });

    expect(result?.reading).toEqual(value);
  });

  it('tells the model the account zone and that a same-clock place is not another timezone', async () => {
    let captured: unknown;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        captured = options.prompt;
        return objectStep(reading());
      },
    });

    await readVisitMessage({
      model,
      timeZone: 'America/Mexico_City',
      messages: [{ direction: 'inbound', body: 'mañana a las 11 am horario de Madrid' }],
    });

    const system = promptText(captured);
    expect(system).toContain('The account time zone is America/Mexico_City.');
    expect(system).toContain('other_timezone is true only when the place the lead names keeps another clock than America/Mexico_City');
  });

  it('leaves the account zone out of the prompt when none is given', async () => {
    let captured: unknown;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        captured = options.prompt;
        return objectStep(reading());
      },
    });

    await readVisitMessage({
      model,
      messages: [{ direction: 'inbound', body: 'mañana a las 11' }],
    });

    const system = promptText(captured);
    expect(system).not.toContain('The account time zone');
    expect(system).toContain('other_timezone means the lead names another city, country or zone for the hour.');
    expect(system).toContain('next_week_weekend');
    expect(system).toContain('24-hour form');
  });

  it('returns null and logs only the error name when generation fails', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let calls = 0;
    try {
      const model = new MockLanguageModelV4({
        doGenerate: async () => {
          calls += 1;
          const error = new Error(SECRET);
          error.name = 'ReadingFailure';
          throw error;
        },
      });
      const result = await readVisitMessage({
        model,
        messages: [{ direction: 'inbound', body: SECRET }],
      });
      expect(result).toBeNull();
      expect(calls).toBe(1);
      expect(log).toHaveBeenCalledWith(
        JSON.stringify({ event: 'assistant_visit_reading_failed', reason: 'ReadingFailure' }),
      );
      const allLogs = JSON.stringify([log.mock.calls, warn.mock.calls, errorLog.mock.calls]);
      expect(allLogs).not.toContain(SECRET);
    } finally {
      log.mockRestore();
      warn.mockRestore();
      errorLog.mockRestore();
    }
  });

  it('returns null when the 6s timeout aborts the call', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      expect(ms).toBe(6000);
      const controller = new AbortController();
      setTimeout(() => {
        controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      }, 5);
      return controller.signal;
    });
    try {
      const model = new MockLanguageModelV4({
        doGenerate: async (options) => new Promise((_, reject) => {
          options.abortSignal?.addEventListener('abort', () => reject(options.abortSignal?.reason));
        }),
      });
      const result = await readVisitMessage({
        model,
        messages: [{ direction: 'inbound', body: SECRET }],
      });
      expect(result).toBeNull();
      expect(log).toHaveBeenCalledWith(
        JSON.stringify({ event: 'assistant_visit_reading_failed', reason: 'TimeoutError' }),
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
    } finally {
      log.mockRestore();
      timeout.mockRestore();
    }
  });
});

describe('readVisitMessage modes', () => {
  function modelReturning(mode: string) {
    const systems: string[] = [];
    const model = new MockLanguageModelV4({
      modelId: 'mock',
      doGenerate: async (options) => {
        systems.push(JSON.stringify(options.prompt));
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ ...reading({ mode: mode as VisitReading['mode'] }) }) }],
          finishReason: { unified: 'stop' as const, raw: 'stop' },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
          warnings: [],
        };
      },
    });
    return { model, systems };
  }
  const messages = [{ direction: 'inbound', body: 'Hola' }];

  it('reads mode online when the agent allows online meetings', async () => {
    const { model, systems } = modelReturning('online');
    const result = await readVisitMessage({ model, messages, timeZone: 'America/Mexico_City', online: true });
    expect(result?.reading.mode).toBe('online');
    expect(systems[0]).toContain('mode online covers a video call');
  });

  it('rejects mode online for an in-person agent, so nothing is read from it', async () => {
    const { model, systems } = modelReturning('online');
    const result = await readVisitMessage({ model, messages, timeZone: 'America/Mexico_City' });
    expect(result).toBeNull();
    expect(systems[0]).not.toContain('mode online covers');
  });
});
