import { Experimental_DecisionMockModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { HINT_TOPICS, HOME_TOPIC_KEYS, selectHintTopics, tagLastMessage } from './hints.ts';

describe('selectHintTopics', () => {
  it('keeps topics at or above 0.15, highest first, at most three, without other', () => {
    expect(selectHintTopics({
      probabilities: {
        other: 0.7,
        price: 0.62,
        feature: 0.4,
        location: 0.3,
        availability: 0.2,
        media: 0.14,
      },
    })).toEqual([
      { key: 'price', label: 'precio', prob: 0.62 },
      { key: 'feature', label: 'característica', prob: 0.4 },
      { key: 'location', label: 'ubicación', prob: 0.3 },
    ]);
  });

  it('drops other before capping at three', () => {
    const topics = selectHintTopics({
      probabilities: { other: 0.9, price: 0.5, feature: 0.4, location: 0.3 },
    });
    expect(topics.map((topic) => topic.key)).toEqual(['price', 'feature', 'location']);
  });

  it('tags building rules and services apart from a home feature', () => {
    expect(selectHintTopics({ probabilities: { rules_services: 0.7, feature: 0.2, other: 0.1 } }))
      .toEqual([
        { key: 'rules_services', label: 'reglas_y_servicios', prob: 0.7 },
        { key: 'feature', label: 'característica', prob: 0.2 },
      ]);
    expect(HOME_TOPIC_KEYS.has('rules_services')).toBe(false);
    expect(HOME_TOPIC_KEYS.has('feature')).toBe(true);
  });

  it('returns empty without probabilities or below the threshold', () => {
    expect(selectHintTopics({})).toEqual([]);
    expect(selectHintTopics({ probabilities: { price: 0.1, other: 0.9 } })).toEqual([]);
  });
});

describe('tagLastMessage', () => {
  it('tags the last lead message and returns its usage', async () => {
    const probabilities = Object.fromEntries(Object.keys(HINT_TOPICS).map((key) => [
      key,
      key === 'price' ? 0.8 : key === 'feature' ? 0.1 : key === 'location' ? 0.1 : 0,
    ]));
    const model = new Experimental_DecisionMockModelV4({
      doDecide: async () => ({
        answers: {
          topic: {
            type: 'choice',
            choice: 'price',
            probabilities,
          },
        },
        usage: { inputTokens: 33, outputTokens: 4 },
        warnings: [],
      }),
    });
    const result = await tagLastMessage({
      model,
      messages: [
        { direction: 'inbound', body: 'hola' },
        { direction: 'outbound', body: '¿en qué te ayudo?' },
        { direction: 'inbound', body: '¿cuánto cuesta?' },
      ],
    });
    expect(result).toEqual({
      topics: [{ key: 'price', label: 'precio', prob: 0.8 }],
      usage: { inputTokens: 33, outputTokens: 4 },
    });
  });

  it('returns null and logs only the error name when the decision fails', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const model = new Experimental_DecisionMockModelV4({
        doDecide: async () => {
          const error = new Error('SECRET LEAD TEXT');
          error.name = 'DecisionFailure';
          throw error;
        },
      });
      const result = await tagLastMessage({
        model,
        messages: [{ direction: 'inbound', body: 'SECRET LEAD TEXT' }],
      });
      expect(result).toBeNull();
      expect(log).toHaveBeenCalledWith(
        JSON.stringify({ event: 'assistant_hint_failed', reason: 'DecisionFailure' }),
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET LEAD TEXT');
    } finally {
      log.mockRestore();
    }
  });
});
