import type { MediaLink } from '@temari/contracts';
import { leadWords } from './lead-media.ts';
import type { Experimental_DecisionModel, LanguageModel } from 'ai';
import { chooseTraced, decideTraced } from './trace.ts';

export type EditGateAnswer = 'nothing' | 'save' | 'reply';

export type EditGateResult = {
  answer: EditGateAnswer;
  usage: { inputTokens?: number; outputTokens?: number };
};

const EDIT_OPTIONS = ['nothing', 'save', 'reply'] as const;

const EDIT_CRITERIA = {
  nothing: 'The edit fixes spelling or wording of ordinary words and does not change what the lead said, wants or is asked. A changed letter in a name, an email or a number is never this option.',
  save: 'A stored fact changed (name, email, budget, preferences), even by one letter or digit, and no question, request or appointment is affected.',
  reply: 'A day, time, home, question, request, yes or no changed, a phone number changed, or it is unclear and could matter.',
} as const;

function isLanguageModel(model: Experimental_DecisionModel | LanguageModel): model is LanguageModel {
  return typeof model === 'object' && 'doGenerate' in model;
}

/** The option with the highest probability; a tie or a missing value is no answer. */
function chosenOption(answer: unknown): EditGateAnswer | null {
  const probabilities = (answer as { type?: string; probabilities?: Record<string, unknown> } | undefined);
  if (probabilities?.type !== 'choice' || probabilities.probabilities === undefined) return null;
  const values = EDIT_OPTIONS.map((option) => [option, probabilities.probabilities![option]] as const);
  if (!values.every(([, value]) => typeof value === 'number' && Number.isFinite(value))) return null;
  const sorted = values.map(([option, value]) => [option, value as number] as const)
    .sort((a, b) => b[1] - a[1]);
  if (sorted[0]![1] === sorted[1]![1]) return null;
  return sorted[0]![0];
}

/**
 * One decision call on an edit of an answered inbound message: does the change need no
 * action, a saved fact, or a reply. A decision model gets 2s; a chat model used instead
 * gets 6s. Any failure, timeout or unclear answer returns null: the caller then does nothing.
 */
export async function gateEdit({
  model,
  messages,
  oldText,
  newText,
  abortSignal,
}: {
  model: Experimental_DecisionModel | LanguageModel;
  messages: readonly { direction: string; body: string; attachments?: readonly MediaLink[] }[];
  oldText: string;
  newText: string;
  abortSignal?: AbortSignal;
}): Promise<EditGateResult | null> {
  const lines = messages.slice(-20).map((message) =>
    `${message.direction === 'inbound' ? 'lead' : 'asistente'}: ${leadWords(message)}`);
  const state = [
    ...lines,
    '',
    'edited message, old text:',
    oldText,
    '',
    'edited message, new text:',
    newText,
  ].join('\n');

  const timeout = AbortSignal.timeout(isLanguageModel(model) ? 6000 : 2000);
  const signal = abortSignal === undefined
    ? timeout
    : AbortSignal.any([abortSignal, timeout]);
  const questions = {
    edit: {
      type: 'choice' as const,
      instructions: 'Decide what the lead\'s edit of an earlier message changes. Give a probability for every option.',
      criteria: EDIT_CRITERIA,
    },
  };
  try {
    const result = isLanguageModel(model)
      ? await chooseTraced('assistant.edit_gate', { model, state, questions, abortSignal: signal })
      : await decideTraced('assistant.edit_gate', { model, state, questions, maxRetries: 0, abortSignal: signal });
    const answer = chosenOption(result.answers.edit);
    if (answer === null) throw new Error('unclear edit answer');
    const usage = {
      ...(result.usage.inputTokens === undefined ? {} : { inputTokens: result.usage.inputTokens }),
      ...(result.usage.outputTokens === undefined ? {} : { outputTokens: result.usage.outputTokens }),
    };
    return { answer, usage };
  } catch (error) {
    console.log(JSON.stringify({
      event: 'assistant_edit_gate_failed',
      reason: error instanceof Error ? error.name : 'UnknownError',
    }));
    return null;
  }
}
