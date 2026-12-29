import type { MediaLink } from '@temari/contracts';
import { leadWords } from './lead-media.ts';
import type { Experimental_DecisionModel } from 'ai';
import { decideTraced } from './trace.ts';

/**
 * One entry per topic the decision model may tag on the last lead message.
 * Criteria stay in English; `label` is the Spanish word rendered into lead_data.
 */
export const HINT_TOPICS = {
  price: { label: 'precio', criteria: 'Asks or comments on price, cost, budget, discounts or payment amount.' },
  feature: { label: 'característica', criteria: 'Asks for a fact of one specific home: size, bedrooms, bathrooms, its amenities, condition or delivery date.' },
  rules_services: { label: 'reglas_y_servicios', criteria: 'Asks how things work in the building or area: parking use, pets, house rules, shared services, maintenance, security, schools or transport.' },
  location: { label: 'ubicación', criteria: 'Mentions or asks about a neighborhood, zone, city, address or location.' },
  availability: { label: 'disponibilidad', criteria: 'Asks whether a home or unit is available or still on the market.' },
  process: { label: 'proceso', criteria: 'Asks about payment, credit, financing, documents, fees or the purchase process.' },
  media: { label: 'medios', criteria: 'Asks for photos, videos, links, plans or other media.' },
  general_info: { label: 'información_general', criteria: 'Asks general information about a home, project or service without a more specific topic.' },
  interest_in_home: { label: 'interés_en_vivienda', criteria: 'Expresses interest in a specific home or asks about one by name.' },
  visit: { label: 'visita', criteria: 'Wants to visit, schedule, reschedule or cancel a visit.' },
  proposed_time: { label: 'hora_propuesta', criteria: 'Names or proposes a specific time or date.' },
  call: { label: 'llamada', criteria: 'Asks for a phone or video call.' },
  human: { label: 'humano', criteria: 'Asks to speak with a person or agent.' },
  search_data: { label: 'datos_de_búsqueda', criteria: 'Provides or changes search criteria such as zone, budget, type or timing.' },
  confirm: { label: 'confirmación', criteria: 'Confirms or accepts something previously offered.' },
  deny: { label: 'negación', criteria: 'Denies or rejects something previously offered.' },
  not_interested: { label: 'sin_interés', criteria: 'Says they are no longer interested or asks to stop.' },
  complaint: { label: 'queja', criteria: 'Complains about the service or the messages received.' },
  other: { label: 'otro', criteria: 'None of the other topics fits.' },
} as const;

export type HintTopicKey = keyof typeof HINT_TOPICS;
export type HintTopicHit = {
  key: Exclude<HintTopicKey, 'other'>;
  label: string;
  prob: number;
};

export type HintMessage = {
  direction: string;
  body: string;
  attachments?: readonly MediaLink[];
};

export type TagLastMessageResult = {
  topics: HintTopicHit[];
  usage: { inputTokens?: number; outputTokens?: number };
};

/** Topics that make homes relevant for the reply. */
export const HOME_TOPIC_KEYS: ReadonlySet<Exclude<HintTopicKey, 'other'>> = new Set([
  'price', 'feature', 'location', 'availability', 'media', 'general_info',
  'interest_in_home', 'visit',
]);

const MIN_PROBABILITY = 0.15;
const MAX_TOPICS = 3;

export function selectHintTopics(answer: {
  probabilities?: Record<string, number>;
}): HintTopicHit[] {
  const probabilities = answer.probabilities;
  if (!probabilities) return [];
  return Object.entries(probabilities)
    .filter(([key, prob]) =>
      key !== 'other'
      && Object.hasOwn(HINT_TOPICS, key)
      && typeof prob === 'number'
      && Number.isFinite(prob)
      && prob >= MIN_PROBABILITY)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TOPICS)
    .map(([key, prob]) => {
      const topicKey = key as Exclude<HintTopicKey, 'other'>;
      return { key: topicKey, label: HINT_TOPICS[topicKey].label, prob };
    });
}

const CRITERIA = Object.fromEntries(
  Object.entries(HINT_TOPICS).map(([key, topic]) => [key, topic.criteria]),
) as Record<HintTopicKey, string>;

/**
 * One decision call over the visible thread: estimates the topics of the last lead
 * message. Any failure or the 2s timeout returns null, never throws.
 */
export async function tagLastMessage({
  model,
  messages,
  abortSignal,
}: {
  model: Experimental_DecisionModel;
  messages: readonly HintMessage[];
  abortSignal?: AbortSignal;
}): Promise<TagLastMessageResult | null> {
  const lastLead = [...messages].reverse().find((message) => message.direction === 'inbound');
  if (!lastLead) return null;

  const lines = messages.slice(-20).map((message) =>
    `${message.direction === 'inbound' ? 'lead' : 'asistente'}: ${leadWords(message)}`);
  const state = [
    ...lines,
    '',
    'last lead message:',
    leadWords(lastLead),
  ].join('\n');

  const timeout = AbortSignal.timeout(2000);
  const signal = abortSignal === undefined
    ? timeout
    : AbortSignal.any([abortSignal, timeout]);

  try {
    const result = await decideTraced('assistant.hint_topics', {
      model,
      state,
      questions: {
        topic: {
          type: 'choice',
          instructions:
            'Estimate which topics the last lead message can mean. Give a probability for every option; several topics may apply.',
          criteria: CRITERIA,
        },
      },
      maxRetries: 0,
      abortSignal: signal,
    });
    const answer = result.answers.topic;
    const usage = {
      ...(result.usage.inputTokens === undefined ? {} : { inputTokens: result.usage.inputTokens }),
      ...(result.usage.outputTokens === undefined ? {} : { outputTokens: result.usage.outputTokens }),
    };
    return {
      topics: answer?.type === 'choice' ? selectHintTopics(answer) : [],
      usage,
    };
  } catch (error) {
    console.log(JSON.stringify({
      event: 'assistant_hint_failed',
      reason: error instanceof Error ? error.name : 'UnknownError',
    }));
    return null;
  }
}
