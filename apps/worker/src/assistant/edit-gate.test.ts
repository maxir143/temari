import { Experimental_DecisionMockModelV4, MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gateEdit } from './edit-gate.ts';

const MESSAGES = [
  { direction: 'outbound', body: '¿Qué día te acomoda para la visita?' },
  { direction: 'inbound', body: 'Mi nombre es Ana Lopez' },
];

const OLD = 'Mi nombre es Ana Lopes';
const NEW = 'Mi nombre es Ana Lopez';

/** The answers the decision model returns for the edit question. */
function choice(edit: 'nothing' | 'save' | 'reply', probabilities?: Record<string, number>) {
  return {
    type: 'choice' as const,
    choice: edit,
    probabilities: probabilities ?? { nothing: edit === 'nothing' ? 1 : 0, save: edit === 'save' ? 1 : 0, reply: edit === 'reply' ? 1 : 0 },
  };
}

function decisionModel(answers: Record<string, unknown> | (() => never), seen: { state?: unknown; questions?: Record<string, unknown> } = {}) {
  return new Experimental_DecisionMockModelV4({
    doDecide: async (callOptions) => {
      seen.state = callOptions.state;
      seen.questions = callOptions.questions as Record<string, unknown>;
      if (typeof answers === 'function') answers();
      return { answers, usage: { inputTokens: 9, outputTokens: 2 }, warnings: [] } as never;
    },
  });
}

function chatModel(text: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text' as const, text }],
      finishReason: { unified: 'stop' as const, raw: 'stop' },
      usage: {
        inputTokens: { total: 9, noCache: 9, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 2, text: 2, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}

describe('gateEdit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the chosen option, with the old and new text in the state and the three options', async () => {
    const seen: { state?: unknown; questions?: Record<string, unknown> } = {};
    const result = await gateEdit({
      model: decisionModel({ edit: choice('save') }, seen),
      messages: MESSAGES,
      oldText: OLD,
      newText: NEW,
    });

    expect(result).toMatchObject({ answer: 'save', usage: { inputTokens: 9, outputTokens: 2 } });
    const state = JSON.stringify(seen.state);
    expect(state).toContain(OLD);
    expect(state).toContain(NEW);
    expect(state).toContain('asistente: ¿Qué día te acomoda para la visita?');
    const question = seen.questions?.edit as { criteria: Record<string, string> };
    expect(Object.keys(question.criteria).sort()).toEqual(['nothing', 'reply', 'save']);
  });

  it('chooses the option the decision model gives the highest probability', async () => {
    const result = await gateEdit({
      model: decisionModel({ edit: choice('reply', { nothing: 0.1, save: 0.3, reply: 0.6 }) }),
      messages: MESSAGES,
      oldText: OLD,
      newText: NEW,
    });
    expect(result?.answer).toBe('reply');
  });

  it('answers nothing for a spelling fix', async () => {
    const result = await gateEdit({
      model: decisionModel({ edit: choice('nothing') }),
      messages: MESSAGES,
      oldText: OLD,
      newText: NEW,
    });
    expect(result?.answer).toBe('nothing');
  });

  it('returns null, never reply, when the decision call fails', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await gateEdit({
      model: decisionModel(() => { throw new Error('gate unavailable'); }),
      messages: MESSAGES,
      oldText: OLD,
      newText: NEW,
    });
    expect(result).toBeNull();
    expect(log.mock.calls.map((call) => String(call[0])).join('\n')).toContain('assistant_edit_gate_failed');
  });

  it('returns null on a tie: an unclear answer is not reply', async () => {
    const result = await gateEdit({
      model: decisionModel({ edit: choice('save', { nothing: 0.4, save: 0.4, reply: 0.2 }) }),
      messages: MESSAGES,
      oldText: OLD,
      newText: NEW,
    });
    expect(result).toBeNull();
  });

  it('returns null when the answer names no edit question', async () => {
    const result = await gateEdit({
      model: decisionModel({ topic: { type: 'choice', choice: 'other', probabilities: { other: 1 } } }),
      messages: MESSAGES,
      oldText: OLD,
      newText: NEW,
    });
    expect(result).toBeNull();
  });

  it('uses the chat model with a structured answer when there is no decision model', async () => {
    const model = chatModel(JSON.stringify({ edit: 'save' }));
    const generate = vi.spyOn(model, 'doGenerate');

    const result = await gateEdit({ model, messages: MESSAGES, oldText: OLD, newText: NEW });

    expect(result?.answer).toBe('save');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('returns null when the chat model answers outside the options', async () => {
    const result = await gateEdit({
      model: chatModel(JSON.stringify({ edit: 'maybe' })),
      messages: MESSAGES,
      oldText: OLD,
      newText: NEW,
    });
    expect(result).toBeNull();
  });
});
