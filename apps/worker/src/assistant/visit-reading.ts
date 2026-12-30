import type { MediaLink } from '@temari/contracts';
import { leadWords } from './lead-media.ts';
import { generateText, Output, type LanguageModel } from 'ai';
import { z } from 'zod';

/**
 * Flat reading of the last lead message: copies words, never computes a date.
 * `mode` is the one place the three readings live: visit (in person), online
 * (a video call or online meeting, only for an agent that allows it) and call
 * (a phone call). The schema without online is the in-person reading.
 */
const readingFields = (modes: readonly ['visit', 'call', 'unknown'] | readonly ['visit', 'online', 'call', 'unknown']) => ({
  intent: z.enum([
    'wants_visit',
    'proposes_time',
    'accepts_offer',
    'declines_offer',
    'asks_times',
    'change_visit',
    'cancel_visit',
    'mentions_booked',
    'none',
  ]),
  mode: z.enum(modes),
  day_kind: z.enum([
    'none',
    'today',
    'tomorrow',
    'day_after_tomorrow',
    'weekday',
    'date',
    'this_week',
    'next_week',
    'weekend',
    'next_weekend',
    'next_week_weekend',
    'weekdays',
  ]),
  weekday: z.enum([
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
    'sunday',
  ]).nullable(),
  next_weekday_said: z.boolean(),
  day_number: z.number().int().min(1).max(31).nullable(),
  day_number_to: z.number().int().min(1).max(31).nullable(),
  month: z.number().int().min(1).max(12).nullable(),
  month_to: z.number().int().min(1).max(12).nullable(),
  day_limit: z.enum(['exact', 'from', 'after']),
  hour: z.number().int().min(0).max(23).nullable(),
  hour_to: z.number().int().min(0).max(23).nullable(),
  minute: z.number().int().min(0).max(59).nullable(),
  meridiem: z.enum(['am', 'pm', 'none']),
  day_part: z.enum(['morning', 'afternoon', 'evening', 'none']),
  time_is_limit: z.enum(['exact', 'from', 'until']),
  offer_index: z.number().int().min(1).nullable(),
  several_times: z.boolean(),
  other_timezone: z.boolean(),
});

export const VisitReading = z.object(readingFields(['visit', 'online', 'call', 'unknown']));
const InPersonVisitReading = z.object(readingFields(['visit', 'call', 'unknown']));

export type VisitReading = z.infer<typeof VisitReading>;

export type VisitMessage = {
  direction: string;
  body: string;
  attachments?: readonly MediaLink[];
};

export type ReadVisitMessageResult = {
  reading: VisitReading;
  usage: { inputTokens?: number; outputTokens?: number };
};

function systemRules(online: boolean): string[] {
  return [
    'Copy only what the last lead message says into a flat reading of a visit request.',
    'Use the chat only to know what the message refers to.',
    'Never compute a date.',
    'Use null or "none" when a field is absent.',
    'The hour is as written, and a meridiem only when it is written.',
    'A number right after a weekday, with no am/pm, colon or "at", is the day of the month, not an hour.',
    'Use offer_index only for an ordinal or a position word; a number near "at" or given with "about", "around", "tipo", "como a las" or "sobre las" is an hour and offer_index stays null.',
    'A single named weekday is day_kind weekday, never weekend.',
    'day_kind weekend means this or any weekend; next_weekend only when the lead says next; weekdays only when no single day is named, so "la próxima semana entre semana" stays next_week.',
    'day_kind next_week_weekend is for a wish that names both next week and the weekend, in any language; a wish that names only the next weekend stays next_weekend.',
    'intent mentions_booked means the lead confirms, reminds or reports a visit already agreed, without asking to move or cancel it.',
    ...(online
      ? [
          'mode online covers a video call or an online meeting the lead wants at a time.',
          'mode call covers a phone call, a "talk", or being contacted at a time; a phone call is never online.',
        ]
      : ['mode call covers a phone call, a video call, an online meeting, a "talk", or being contacted at a time.']),
    'several_times means the message gives more than one possible day or hour.',
    'hour_to and day_number_to are the end of a range ("between X and Y"); a range of hours fills hour and hour_to and is never several_times.',
    'month is the month written next to the first (or only) day; month_to is the month written next to the last day of a range. Copy a month only into the field of the day it is written next to.',
    'When the two ends of an hour range carry different meridiems, write both hours in 24-hour form with meridiem none; this is the one exception to the hour being as written.',
    'day_limit is from for an open day limit like "from Thursday on", and after for "after the 20th"; otherwise exact.',
    'When a weekday and an "after <date>" come together, put the weekday in weekday, the date in day_number and month, and day_limit after.',
  ];
}

function systemPrompt(timeZone: string | undefined, online: boolean): string {
  // Without the account zone the reader keeps the plain other_timezone rule; with it, a named zone on that same clock is not another one.
  const zoneRules = timeZone === undefined
    ? ['other_timezone means the lead names another city, country or zone for the hour.']
    : [
      `The account time zone is ${timeZone}.`,
      `other_timezone is true only when the place the lead names keeps another clock than ${timeZone}; a place on that same clock is false.`,
    ];
  return [...systemRules(online), ...zoneRules].join(' ');
}

function buildPrompt(messages: readonly VisitMessage[], lastLead: VisitMessage): string {
  const lines = messages.slice(-12).map((message) =>
    `${message.direction === 'inbound' ? 'lead' : 'asistente'}: ${leadWords(message)}`);
  return [
    ...lines,
    '',
    'last lead message:',
    leadWords(lastLead),
  ].join('\n');
}

/**
 * One structured generateText call copies the visit time words from the last lead message.
 * Any error or the 6s timeout returns null and never throws.
 */
export async function readVisitMessage({
  model,
  messages,
  timeZone,
  online = false,
  abortSignal,
}: {
  model: LanguageModel;
  messages: readonly VisitMessage[];
  timeZone?: string;
  /** The agent allows online meetings: the reading may say mode online. */
  online?: boolean;
  abortSignal?: AbortSignal;
}): Promise<ReadVisitMessageResult | null> {
  const lastLead = [...messages].reverse().find((message) => message.direction === 'inbound');
  if (!lastLead) return null;

  const timeout = AbortSignal.timeout(6000);
  const signal = abortSignal === undefined
    ? timeout
    : AbortSignal.any([abortSignal, timeout]);

  try {
    const result = await generateText({
      model,
      system: systemPrompt(timeZone, online),
      prompt: buildPrompt(messages, lastLead),
      output: Output.object({ schema: online ? VisitReading : InPersonVisitReading }),
      maxRetries: 0,
      abortSignal: signal,
    });
    const usage = {
      ...(result.usage.inputTokens === undefined ? {} : { inputTokens: result.usage.inputTokens }),
      ...(result.usage.outputTokens === undefined ? {} : { outputTokens: result.usage.outputTokens }),
    };
    return { reading: result.output, usage };
  } catch (error) {
    console.log(JSON.stringify({
      event: 'assistant_visit_reading_failed',
      reason: error instanceof Error ? error.name : 'UnknownError',
    }));
    return null;
  }
}
