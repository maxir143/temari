import type { MediaLink } from '@temari/contracts';
import { leadWords } from './lead-media.ts';
import type { Experimental_DecisionModel, LanguageModel } from 'ai';
import { chooseTraced, decideTraced } from './trace.ts';

/** `online` marks an online meeting: a video call the lead asks for is then not a refusal. */
export type VisitConsentAction =
  | { kind: 'book'; timeZone: string; startsAt: Date; online?: boolean }
  | { kind: 'move'; timeZone: string; to: Date; online?: boolean }
  | { kind: 'cancel'; timeZone: string; online?: boolean };

export type LeadAgreedResult = {
  agreed: boolean;
  /** The last lead message names only other weekdays than the planned visit. */
  weekdayClash: boolean;
  usage: { inputTokens?: number; outputTokens?: number };
};

const DOES_CRITERIA = {
  gives_time: 'The last lead message names a day, an hour or both for a visit, even as a question, with typing mistakes, or different from the times the assistant offered.',
  accepts: 'The last lead message clearly says yes to the exact visit, time, change or cancellation the assistant just proposed, and adds no condition that delays it.',
  asks_action: 'The last lead message itself asks to book, move or cancel the visit.',
  call_instead: 'The last lead message asks for a phone call or a video call instead of a visit in person, or it gives a time for a call the lead asked for just before.',
  declines: 'The last lead message says no, postpones, or sets a condition that must happen before the visit.',
  no_decision: 'The last lead message does none of these: it only thanks, greets, asks for information or talks about a home without choosing a time.',
} as const;

/** An agent that allows online meetings: a video call is the visit asked for, only a phone call is instead. */
const ONLINE_DOES_CRITERIA = {
  ...DOES_CRITERIA,
  call_instead: 'The last lead message asks for a phone call instead of a visit or an online meeting, or it gives a time for a phone call the lead asked for just before.',
} as const;

const CONFIRMATION_PREFIXES = [
  'Visita agendada:',
  'Visita reagendada:',
  'Visita cancelada:',
  'Visit booked:',
  'Visit rescheduled:',
  'Visit cancelled:',
  'Reunión en línea agendada:',
  'Reunión en línea reagendada:',
  'Reunión en línea cancelada:',
  'Online meeting booked:',
  'Online meeting rescheduled:',
  'Online meeting cancelled:',
];

/** Video and online-meeting words only; an online action treats them as the meeting, not as a refusal. */
export const VIDEO_WORDS = [
  'videollamada', 'videollamadas', 'video llamada', 'videocall', 'video call', 'zoom', 'google meet',
];

const VISIT_WORDS = [
  'visita', 'visitar', 'visitarlo', 'visitarla', 'presencial', 'en persona', 'verlo', 'verla',
  'conocer', 'conocerlo', 'conocerla', 'visit', 'in person',
];

const HOUR_CRITERIA = {
  yes: 'In some message the lead names an hour for the visit, or says yes to one hour the assistant proposed.',
  no: 'The lead never names nor accepts an hour. Hours that only the assistant wrote do not count.',
} as const;

const WEEKDAYS: Record<string, string> = {
  lunes: 'monday',
  martes: 'tuesday',
  miercoles: 'wednesday',
  jueves: 'thursday',
  viernes: 'friday',
  sabado: 'saturday',
  domingo: 'sunday',
  monday: 'monday',
  tuesday: 'tuesday',
  wednesday: 'wednesday',
  thursday: 'thursday',
  friday: 'friday',
  saturday: 'saturday',
  sunday: 'sunday',
};

function normalizeWord(word: string): string {
  return word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length]!;
}

/** Weekdays (English names) the text names, with typing mistakes allowed by name length. */
function weekdaysNamed(text: string): Set<string> {
  const named = new Set<string>();
  const words = normalizeWord(text).split(/[^a-z]+/).filter((word) => word !== '' && word !== 'vienes');
  for (const word of words) {
    for (const [name, day] of Object.entries(WEEKDAYS)) {
      const allowed = name.length >= 8 ? 2 : name.length >= 6 ? 1 : 0;
      if (editDistance(word, name) <= allowed) named.add(day);
    }
  }
  return named;
}

function weekdayOf(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' })
    .format(date)
    .toLowerCase();
}

const MONTHS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};

const ENGLISH_MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const HOUR_PATTERN = /\b\d{1,2}\s*(?:[ap]\.?\s?m\b\.?|hrs?\b|h\b)|\b\d{1,2}:\d{2}\b|\ba las? \d{1,2}\b|\bat \d{1,2}\b/;

/** Day and month the text names: "30 de diciembre", "30 December", "30th of December" or "December 30", accents and case ignored. */
function datesOf(text: string): Array<{ day: number; month: number }> {
  const folded = normalizeWord(text);
  const spanish = Object.keys(MONTHS).join('|');
  const english = Object.keys(ENGLISH_MONTHS).join('|');
  return [
    ...[...folded.matchAll(new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${spanish})\\b`, 'g'))]
      .map((match) => ({ day: Number(match[1]), month: MONTHS[match[2]!]! })),
    ...[...folded.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${english})\\b`, 'g'))]
      .map((match) => ({ day: Number(match[1]), month: ENGLISH_MONTHS[match[2]!]! })),
    ...[...folded.matchAll(new RegExp(`\\b(${english})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'g'))]
      .map((match) => ({ day: Number(match[2]), month: ENGLISH_MONTHS[match[1]!]! })),
  ];
}

function dayMonthOf(date: Date, timeZone: string): { day: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, day: 'numeric', month: 'numeric' })
    .formatToParts(date);
  return {
    day: Number(parts.find((part) => part.type === 'day')?.value),
    month: Number(parts.find((part) => part.type === 'month')?.value),
  };
}

/** True when the text names a date (accents and case ignored) equal to the planned day and month. */
function namesPlannedDate(text: string, planned: Date, timeZone: string): boolean {
  const target = dayMonthOf(planned, timeZone);
  return datesOf(text).some((date) => date.day === target.day && date.month === target.month);
}

/** Local calendar day of the instant, as a day count, so two days can be subtracted. */
function localDayOf(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(value('year'), value('month') - 1, value('day')) / 86_400_000;
}

/** Days after the send day the normalized text names: hoy 0, mañana 1, pasado mañana 2. "la mañana" is a part of the day. */
function relativeDaysNamed(text: string): Set<number> {
  const days = new Set<number>();
  const rest = text.replace(/\bpasado manana\b|\bday after tomorrow\b/g, () => {
    days.add(2);
    return ' ';
  });
  if (/\b(hoy|today)\b/.test(rest)) days.add(0);
  if (/\btomorrow\b/.test(rest)) days.add(1);
  for (const match of rest.matchAll(/\b(\w+) manana\b|\bmanana\b/g)) {
    if (match[1] !== 'la' && match[1] !== 'esta') days.add(1);
  }
  return days;
}

/**
 * True when one earlier lead message names an hour and the planned day: a date that
 * must equal the planned one, or a weekday when the message names no date. A message
 * with no date and no weekday counts when it names one relative day, counted from the
 * day it was sent; a message without a send time does not count.
 */
function askedForVisit(
  messages: readonly { body: string; createdAt?: Date }[],
  planned: Date,
  timeZone: string,
): boolean {
  return messages.some(({ body, createdAt }) => {
    if (!HOUR_PATTERN.test(normalizeWord(body))) return false;
    if (datesOf(body).length > 0) return namesPlannedDate(body, planned, timeZone);
    const named = weekdaysNamed(body);
    if (named.size > 0) return named.has(weekdayOf(planned, timeZone));
    if (createdAt === undefined) return false;
    const days = relativeDaysNamed(normalizeWord(body));
    return days.size === 1
      && days.has(localDayOf(planned, timeZone) - localDayOf(createdAt, timeZone));
  });
}

/** True when the text names one of the words as whole words (accents and case ignored). */
function mentions(text: string, words: readonly string[]): boolean {
  const padded = ` ${normalizeWord(text).replace(/[^a-z0-9]+/g, ' ').trim()} `;
  return words.some((word) => padded.includes(` ${word} `));
}

function isConfirmation(body: string): boolean {
  return body.split('\n')
    .some((line) => CONFIRMATION_PREFIXES.some((prefix) => line.trimStart().startsWith(prefix)));
}

function plannedAt(action: VisitConsentAction): Date | null {
  if (action.kind === 'book') return action.startsAt;
  if (action.kind === 'move') return action.to;
  return null;
}

export function todayLine(now: Date, timeZone: string): string {
  return `hoy: ${new Intl.DateTimeFormat('es', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now)}`;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A chat model without a decision model: one generateText call answers the same questions. */
function isLanguageModel(model: Experimental_DecisionModel | LanguageModel): model is LanguageModel {
  return typeof model === 'object' && 'doGenerate' in model;
}

/**
 * One decision call over the newest visible messages: does the last lead message
 * accept the planned visit action, and did the lead choose an hour. A book or move
 * whose named weekdays miss the planned day is refused without a call. A decision
 * model gets 4s; a chat model used instead gets 6s. Any failure or timeout returns null.
 */
export async function leadAgreedToVisit({
  model,
  messages,
  action,
  now,
  abortSignal,
}: {
  model: Experimental_DecisionModel | LanguageModel;
  messages: readonly { direction: string; body: string; createdAt?: Date; attachments?: readonly MediaLink[] }[];
  action: VisitConsentAction;
  now: Date;
  abortSignal?: AbortSignal;
}): Promise<LeadAgreedResult | null> {
  const lastLead = [...messages].reverse().find((message) => message.direction === 'inbound');
  if (!lastLead) return null;

  const planned = plannedAt(action);
  // A video call is the meeting itself for an online agent; a phone call is still a call.
  const videoWords = action.online === true ? [] : VIDEO_WORDS;
  const lastLeadIndex = messages.lastIndexOf(lastLead);
  const priorOutbound = messages.slice(0, lastLeadIndex).reverse()
    .find((message) => message.direction === 'outbound');
  const confirmed = priorOutbound !== undefined && isConfirmation(priorOutbound.body);
  // Earlier asks the newest code-written confirmation already answered do not count.
  const confirmationIndex = messages.findLastIndex((message) =>
    message.direction === 'outbound' && isConfirmation(message.body));
  if (planned !== null) {
    // The newest call or visit word since the confirmation decides; a call request stays in force until the lead names a visit.
    const decider = messages.filter((message, index) =>
      (message.direction === 'inbound' && index > confirmationIndex)
      || (message === priorOutbound && mentions(leadWords(message), VISIT_WORDS) && !mentions(leadWords(message), videoWords)))
      .findLast((message) => mentions(leadWords(message), videoWords) || mentions(leadWords(message), VISIT_WORDS));
    if (decider && mentions(leadWords(decider), videoWords) && !mentions(leadWords(decider), VISIT_WORDS)) {
      return { agreed: false, weekdayClash: false, usage: {} };
    }
  }
  if (planned !== null) {
    const named = weekdaysNamed(leadWords(lastLead));
    const dateMatches = namesPlannedDate(leadWords(lastLead), planned, action.timeZone);
    if (!dateMatches && named.size > 0 && !named.has(weekdayOf(planned, action.timeZone))) {
      return { agreed: false, weekdayClash: true, usage: {} };
    }
  }
  const askedEarlier = planned !== null && askedForVisit(
    messages.slice(confirmationIndex + 1, lastLeadIndex)
      .filter((message) => message.direction === 'inbound')
      .slice(-3)
      .map((message) => ({ body: leadWords(message), createdAt: message.createdAt })),
    planned,
    action.timeZone,
  );

  const lines = messages.slice(-12).map((message) =>
    `${message.direction === 'inbound' ? 'lead' : 'asistente'}: ${leadWords(message)}`);
  const state = [
    todayLine(now, action.timeZone),
    '',
    ...lines,
    '',
    'last lead message:',
    leadWords(lastLead),
  ].join('\n');

  const timeout = AbortSignal.timeout(isLanguageModel(model) ? 6000 : 4000);
  const signal = abortSignal === undefined
    ? timeout
    : AbortSignal.any([abortSignal, timeout]);

  const questions = {
    does: {
      type: 'choice' as const,
      instructions: 'Decide what the last lead message does about the visit. Give a probability for every option.',
      criteria: action.online === true ? ONLINE_DOES_CRITERIA : DOES_CRITERIA,
    },
    hour: {
      type: 'choice' as const,
      instructions: 'Decide whether the lead chose an hour for the visit anywhere in the chat. Give a probability for every option.',
      criteria: HOUR_CRITERIA,
    },
  };
  try {
    const result = isLanguageModel(model)
      ? await chooseTraced('assistant.visit_consent', { model, state, questions, abortSignal: signal })
      : await decideTraced('assistant.visit_consent', { model, state, questions, maxRetries: 0, abortSignal: signal });
    const does = result.answers.does?.type === 'choice'
      ? result.answers.does.probabilities
      : undefined;
    const hour = result.answers.hour?.type === 'choice'
      ? result.answers.hour.probabilities
      : undefined;
    const usage = {
      ...(result.usage.inputTokens === undefined ? {} : { inputTokens: result.usage.inputTokens }),
      ...(result.usage.outputTokens === undefined ? {} : { outputTokens: result.usage.outputTokens }),
    };
    const accepts = confirmed ? 0 : does?.accepts;
    const actionParts = [does?.gives_time, accepts, does?.asks_action];
    const actionYes = actionParts.every((value) => finite(value))
      && actionParts.reduce((total, value) => total + (value ?? 0), 0) >= 0.5;
    const hourYes = action.kind === 'cancel' || (finite(hour?.yes) && hour.yes >= 0.5);
    const declines = does?.declines;
    const callInstead = does?.call_instead;
    const askedYes = askedEarlier
      && finite(declines) && declines < 0.5
      && finite(callInstead) && callInstead < 0.5;
    return { agreed: (actionYes && hourYes) || askedYes, weekdayClash: false, usage };
  } catch (error) {
    console.log(JSON.stringify({
      event: 'assistant_visit_consent_failed',
      reason: error instanceof Error ? error.name : 'UnknownError',
    }));
    return null;
  }
}
