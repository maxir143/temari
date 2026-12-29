import { getActiveTraceId, propagateAttributes, startActiveObservation } from '@langfuse/tracing';
import {
  InMemorySpanExporter,
  NodeTracerProvider,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-node';
import { Experimental_DecisionMockModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideTraced, traceRun } from './trace.ts';

const QUESTIONS = {
  topic: {
    type: 'choice' as const,
    instructions: 'Pick one.',
    criteria: { yes: 'Yes.', no: 'No.' },
  },
};

function decisionModel(behaviour: 'answer' | 'fail') {
  return new Experimental_DecisionMockModelV4({
    doDecide: async () => {
      if (behaviour === 'fail') throw new Error('provider down');
      return {
        answers: {
          topic: { type: 'choice' as const, choice: 'yes', probabilities: { yes: 1, no: 0 } },
        },
        usage: { inputTokens: 11, outputTokens: 4 },
        warnings: [],
      };
    },
  });
}

const decide = (model: ReturnType<typeof decisionModel>) => decideTraced('assistant.test_decision', {
  model,
  state: 'lead: sí, el lunes',
  questions: QUESTIONS,
  maxRetries: 0,
});

// Without a registered tracer provider (telemetry off) nothing is recorded.
describe('trace off', () => {
  it('passes values through and records no trace', async () => {
    const seen: Array<string | undefined> = [];
    const result = await traceRun('assistant.reply', { tags: ['reply'] }, async () => {
      seen.push(getActiveTraceId());
      const decided = await decide(decisionModel('answer'));
      return decided.answers.topic?.type;
    });
    expect(result).toBe('choice');
    expect(seen).toEqual([undefined]);
  });
});

describe('trace on', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

  beforeAll(() => {
    provider.register();
  });
  afterAll(async () => {
    await provider.shutdown();
  });

  function spans() {
    return exporter.getFinishedSpans();
  }
  function named(name: string) {
    const found = spans().find((span) => span.name === name);
    if (!found) throw new Error(`no span ${name}`);
    return found;
  }

  it('puts the main call and a decision under one trace', async () => {
    exporter.reset();
    await traceRun('assistant.reply', {
      traceName: 'assistant.reply',
      userId: 'account-1',
      sessionId: 'lead-1',
      tags: ['reply'],
      metadata: { prompt_version: 'v1' },
    }, async () => {
      await startActiveObservation('main_call', async () => undefined);
      await decide(decisionModel('answer'));
    });

    const traceIds = new Set(spans().map((span) => span.spanContext().traceId));
    expect(traceIds.size).toBe(1);
    const root = named('assistant.reply');
    expect(root.spanContext().spanId).toBe(named('assistant.test_decision').parentSpanContext?.spanId);
    expect(named('main_call').parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(root.attributes['user.id']).toBe('account-1');
    expect(root.attributes['session.id']).toBe('lead-1');
  });

  it('merges tags from an outer propagation with the run tags', async () => {
    exporter.reset();
    await propagateAttributes({ tags: ['eval'], metadata: { case: 'c1' } }, () => traceRun(
      'assistant.listen',
      { tags: ['listen'], metadata: { prompt_version: 'v1' } },
      async () => undefined,
    ));
    expect(named('assistant.listen').attributes['langfuse.trace.tags']).toEqual(['eval', 'listen']);
  });

  it('records usage on the decision generation', async () => {
    exporter.reset();
    await traceRun('assistant.reply', { tags: ['reply'] }, () => decide(decisionModel('answer')));
    const usage = named('assistant.test_decision').attributes['langfuse.observation.usage_details'];
    expect(JSON.parse(String(usage))).toEqual({ input: 11, output: 4 });
  });

  it('marks a failed decision as an error and rethrows it', async () => {
    exporter.reset();
    await expect(traceRun('assistant.reply', { tags: ['reply'] }, () => decide(decisionModel('fail'))))
      .rejects.toThrow('provider down');
    expect(named('assistant.test_decision').attributes['langfuse.observation.level']).toBe('ERROR');
  });
});
