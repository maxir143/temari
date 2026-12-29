import {
  propagateAttributes,
  startActiveObservation,
  type PropagateAttributesParams,
} from '@langfuse/tracing';
import { experimental_decide, generateText, Output, type LanguageModel } from 'ai';
import { z } from 'zod';

type DecideOptions = Parameters<typeof experimental_decide>[0];
type DecideResult = Awaited<ReturnType<typeof experimental_decide>>;

/** One Langfuse trace per run: the root span carries the attributes, every child lands under it. */
export function traceRun<T>(
  name: string,
  attributes: PropagateAttributesParams,
  fn: () => Promise<T>,
): Promise<T> {
  return startActiveObservation(name, () => propagateAttributes(attributes, fn));
}

/**
 * A decision call as a Langfuse generation. The AI SDK integration skips
 * experimental_decide, so this is the only record of it. Errors pass through.
 */
export function decideTraced(name: string, options: DecideOptions): Promise<DecideResult> {
  const modelId = typeof options.model === 'string' ? options.model : options.model.modelId;
  return startActiveObservation(name, async (generation) => {
    generation.update({ model: modelId, input: options.state });
    try {
      const result = await experimental_decide(options);
      const { inputTokens, outputTokens } = result.usage;
      generation.update({
        output: result.answers,
        usageDetails: {
          ...(inputTokens === undefined ? {} : { input: inputTokens }),
          ...(outputTokens === undefined ? {} : { output: outputTokens }),
        },
      });
      return result;
    } catch (error) {
      generation.update({
        level: 'ERROR',
        statusMessage: error instanceof Error ? error.message : 'UnknownError',
      });
      throw error;
    }
  }, { asType: 'generation' });
}

export type ChoiceQuestion = { instructions: string; criteria: Readonly<Record<string, string>> };

/**
 * The same choice questions as one structured generateText call, for a chat model with no
 * decision model. One option per question, returned as probabilities (1 for the chosen
 * option, 0 for the rest) so a caller reads both paths alike. Errors pass through.
 */
export function chooseTraced(name: string, options: {
  model: LanguageModel;
  state: string;
  questions: Readonly<Record<string, ChoiceQuestion>>;
  abortSignal?: AbortSignal;
}): Promise<{ answers: Record<string, { type: 'choice'; probabilities: Record<string, number> }>; usage: { inputTokens?: number; outputTokens?: number } }> {
  const names = Object.keys(options.questions);
  const schema = z.object(Object.fromEntries(names.map((question) => [
    question,
    z.enum(Object.keys(options.questions[question]!.criteria) as [string, ...string[]]),
  ])));
  const system = names.map((question) => {
    const { instructions, criteria } = options.questions[question]!;
    return [`${question}: ${instructions}`, ...Object.entries(criteria).map(([key, text]) => `- ${key}: ${text}`)].join('\n');
  }).join('\n\n');
  const modelId = typeof options.model === 'string' ? options.model : options.model.modelId;
  return startActiveObservation(name, async (generation) => {
    generation.update({ model: modelId, input: options.state });
    try {
      const result = await generateText({
        model: options.model,
        system: `Answer every question with exactly one option.\n\n${system}`,
        prompt: options.state,
        output: Output.object({ schema }),
        maxRetries: 0,
        ...(options.abortSignal === undefined ? {} : { abortSignal: options.abortSignal }),
      });
      const answers = Object.fromEntries(names.map((question) => {
        const chosen = result.output[question];
        return [question, {
          type: 'choice' as const,
          probabilities: Object.fromEntries(Object.keys(options.questions[question]!.criteria)
            .map((key) => [key, key === chosen ? 1 : 0])),
        }];
      }));
      const { inputTokens, outputTokens } = result.usage;
      generation.update({
        output: answers,
        usageDetails: {
          ...(inputTokens === undefined ? {} : { input: inputTokens }),
          ...(outputTokens === undefined ? {} : { output: outputTokens }),
        },
      });
      return { answers, usage: { inputTokens, outputTokens } };
    } catch (error) {
      generation.update({
        level: 'ERROR',
        statusMessage: error instanceof Error ? error.message : 'UnknownError',
      });
      throw error;
    }
  }, { asType: 'generation' });
}
