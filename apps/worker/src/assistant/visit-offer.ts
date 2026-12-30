import type { Experimental_DecisionModel } from 'ai';
import { leadWords } from './lead-media.ts';
import { todayLine } from './visit-consent.ts';
import { decideTraced } from './trace.ts';
import type { VisitMessage, VisitReading } from './visit-reading.ts';

export type OfferChoice =
  | { kind: 'offer'; index: number }
  | { kind: 'other' }
  | { kind: 'unclear' };

export type OfferChoiceResult = {
  choice: OfferChoice;
  usage: { inputTokens?: number; outputTokens?: number };
};

function describeOffer(startsAt: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(startsAt));
}

/** The one option at 0.5 or more; a tie or no such option is unclear. */
function chosenOffer(answer: unknown, keys: readonly string[]): OfferChoice {
  const probabilities = answer as { type?: string; probabilities?: Record<string, unknown> } | undefined;
  if (probabilities?.type !== 'choice' || probabilities.probabilities === undefined) return { kind: 'unclear' };
  const values = keys.map((key) => [key, probabilities.probabilities![key]] as const);
  if (!values.every(([, value]) => typeof value === 'number' && Number.isFinite(value))) return { kind: 'unclear' };
  const sorted = values.map(([key, value]) => [key, value as number] as const)
    .sort((a, b) => b[1] - a[1]);
  const [best, next] = sorted;
  if (best![1] < 0.5 || (next !== undefined && next[1] === best![1])) return { kind: 'unclear' };
  if (best![0] === 'other') return { kind: 'other' };
  if (best![0] === 'unclear') return { kind: 'unclear' };
  return { kind: 'offer', index: Number(best![0].slice('offer_'.length)) };
}

/**
 * One decision call on which offered time the last lead message accepts. Any error,
 * timeout or unclear answer returns null: the caller keeps the reader's own reading.
 */
export async function chooseOffer({
  model,
  messages,
  offered,
  timeZone,
  now,
  abortSignal,
}: {
  model: Experimental_DecisionModel;
  messages: readonly VisitMessage[];
  /** The offered start times, in the order they were offered (position 1 is the first). */
  offered: readonly string[];
  timeZone: string;
  now: Date;
  abortSignal?: AbortSignal;
}): Promise<OfferChoiceResult | null> {
  const lastLead = [...messages].reverse().find((message) => message.direction === 'inbound');
  if (!lastLead) return null;

  const lines = messages.slice(-12).map((message) =>
    `${message.direction === 'inbound' ? 'lead' : 'asistente'}: ${leadWords(message)}`);
  const state = [
    todayLine(now, timeZone),
    '',
    ...lines,
    '',
    'last lead message:',
    leadWords(lastLead),
  ].join('\n');

  const timeout = AbortSignal.timeout(4000);
  const signal = abortSignal === undefined
    ? timeout
    : AbortSignal.any([abortSignal, timeout]);

  const offerKeys = offered.map((_, index) => `offer_${index + 1}`);
  const criteria: Record<string, string> = {};
  offered.forEach((startsAt, index) => {
    const position = index === 0
      ? 'the first one'
      : index === offered.length - 1 ? 'the last one' : `offer ${index + 1} of ${offered.length}`;
    criteria[`offer_${index + 1}`] = `The lead accepts or points at ${position}, which is ${describeOffer(startsAt, timeZone)} in ${timeZone}.`;
  });
  criteria.other = 'The lead names a day or an hour that none of the offers has, even while accepting to meet, or asks for another time.';
  criteria.unclear = 'The lead agrees without saying which of several offers, or the words fit more than one offer.';
  const questions = {
    offer: {
      type: 'choice' as const,
      instructions: 'Decide which offered time the last lead message accepts. Give a probability for every option.',
      criteria,
    },
  };
  try {
    const result = await decideTraced('assistant.offer_choice', {
      model,
      state,
      questions,
      maxRetries: 0,
      abortSignal: signal,
    });
    const usage = {
      ...(result.usage.inputTokens === undefined ? {} : { inputTokens: result.usage.inputTokens }),
      ...(result.usage.outputTokens === undefined ? {} : { outputTokens: result.usage.outputTokens }),
    };
    return { choice: chosenOffer(result.answers.offer, [...offerKeys, 'other', 'unclear']), usage };
  } catch (error) {
    console.log(JSON.stringify({
      event: 'assistant_offer_choice_failed',
      reason: error instanceof Error ? error.name : 'UnknownError',
    }));
    return null;
  }
}

/** The reading with the lead's choice written into it: an offer points at that position, another time is the lead's own. */
export function readingWithChoice(reading: VisitReading, choice: OfferChoice): VisitReading {
  // The chosen offer is the only one the resolver sees, so its position is 1.
  if (choice.kind === 'offer') return { ...reading, offer_index: 1 };
  if (choice.kind === 'other') return { ...reading, intent: 'proposes_time', offer_index: null };
  return reading;
}
