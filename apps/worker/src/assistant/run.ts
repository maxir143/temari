import {
  conversationTag,
  knowledgeSearch,
  leadContactSaveFields,
  leadDiscard,
  MediaLink,
  LeadMediaLink,
  leadHandoff,
  leadOptOut,
  localeForCountry,
  messageSendEmail,
  propertyBrief,
  MeetingMode,
  propertySearch,
  qualificationFields,
  renderTemplate,
  resolvePace,
  resolveQuietHours,
  vocabularySearch,
  type CommandName,
  type MessageChannel,
  type ModelSlot,
  type SecretProvider,
} from '@temari/contracts';
import {
  CommandError,
  countRecentAssistantReplies,
  executeCommand,
  executeQuery,
  findMentionedHomes,
  findNamedHomes,
  findNewestMessageWithMedia,
  foldPropertyChanges,
  inScopeHomeIds,
  inventoryScopeIsEmpty,
  loadAssistantTurn,
  loadLeadCalendar,
  loadLeadInventoryScope,
  loadPropertyChangeSteps,
  loadReplyWatch,
  loadLeadInboundTexts,
  loadLeadRunState,
  mainUseOfAccount,
  nextSendableAt,
  nextTeamOpenAt,
  type AssistantContext,
  type AssistantTurn,
  type CommandContext,
  type Db,
  type Handler,
  type InventoryScope,
  type PropertyChange,
} from '@temari/core';
import { propagateAttributes } from '@langfuse/tracing';
import { RetryableError } from '@temari/adapters';
import { isDeepStrictEqual } from 'node:util';
import {
  generateText,
  hasToolCall,
  isStepCount,
  tool,
  type Experimental_DecisionModel,
  type LanguageModel,
  type ModelMessage,
  type Tool,
} from 'ai';
import { z } from 'zod';
import { buildHistoryMessages, historyHasDeleted, historyHasMarks, liveMessages, loadRunConfig, recordTokenUsage, retryableModelFailure, unavailableStatus } from './shared.ts';
import { clock, formatDay, formatSlot, type Slot } from './scheduling.ts';
import {
  bookedConfirmation,
  cancelledConfirmation,
  createVisitHelpers,
  findSlotsInput,
  rescheduledConfirmation,
  textLocale,
  type VisitSlot,
} from './visits.ts';
import { unbackedClaims } from './claims.ts';
import { createPriceSources, type PriceSources } from './prices.ts';
import { contactCorrectionFor, contactInInbound, homeNameIn } from './contact.ts';
import { missingFact } from './missing-fact.ts';
import { leadLanguageOf, type LeadLanguage } from './language.ts';
import { dropRepeatedNotFound, dropRepeatedQuestion, topicsAskedTwice } from './asked-topics.ts';
import { REPLY_PROMPT, type EditPromptInput, type ReplyMove } from './prompts.ts';
import { handoffNote, leadCard, priceAmount, type LeadCard } from './lead-card.ts';
import { withoutTwins, type TwinHome } from './twin-homes.ts';
import {
  LEAD_HISTORY_DESCRIPTION,
  leadHistoryInput,
  readLeadHistory,
  refersToHistory,
} from './lead-history.ts';
import { HOME_TOPIC_KEYS, tagLastMessage } from './hints.ts';
import { traceRun } from './trace.ts';
import { leadWords, readLeadMedia, type LeadMediaDeps } from './lead-media.ts';
import { onlyCourtesy } from './courtesy.ts';
import { readVisitMessage } from './visit-reading.ts';
import { leadAgreedToVisit, type VisitConsentAction } from './visit-consent.ts';
import { chooseOffer, readingWithChoice } from './visit-offer.ts';
import { CLOSEST_NOTE, currencyOfCountry, needsMainUse, nearestHomes, openSearch, relaxedSearches, type SearchInput } from './closest-homes.ts';
import { chosenOfferIsAmbiguous, hourBoundsWithoutDay, namedClock, resolveVisitTime } from './visit-time.ts';
import {
  knownDayOf,
  lastOfferedDay,
  nextVisitMove,
  offeredTimesFromReply,
  type ReplyOffers,
  type VisitMoveHome,
} from './visit-move.ts';
import {
  listMessages,
  listMessagesInput,
  searchMessages,
  searchMessagesInput,
} from './thread.ts';

type VocabEntry = { key: string; label: string };

const INTEREST_TOPIC_KEYS: ReadonlySet<string> = new Set([
  'interest_in_home', 'visit', 'price', 'feature', 'availability',
]);

export type AssistantRunDeps = {
  db: Db;
  model: LanguageModel;
  modelId: string;
  decisionModel?: Experimental_DecisionModel;
  /** The chat model, used for the lead's-yes check only when there is no decision model. */
  consentModel?: LanguageModel;
  // Mock-model tests and evals may omit these; the worker resolver always supplies them.
  slot?: ModelSlot;
  provider?: SecretProvider;
  locale?: 'es-MX' | 'es-ES';
  handlers?: Partial<Record<CommandName, Handler>>;
  hostTools?: (accountId: string, hostServers: string[] | null) => Promise<{
    tools: Record<string, Tool>;
    readOnly?: ReadonlySet<string>;
    close(): Promise<void>;
  }>;
  /** Clock and sleep for the chat hold; tests inject both so no test sleeps for real. */
  now?: () => Date;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Aborts a hold when the worker shuts down. */
  signal?: AbortSignal;
  /** Reads the lead's inbound photos and voice notes before the prompt; absent = no reads. */
  media?: LeadMediaDeps;
};

export type AssistantRunJob = {
  accountId: string;
  leadId: string;
  purpose: 'first_contact' | 'reply' | 'follow_up' | 'rebook' | 'edit';
  /** An edit run: the edited inbound, the version the event named, the text it replaced and the gate's answer. */
  edit?: { messageId: string; version: number; oldText: string; olderTexts: string[]; gate: 'save' | 'reply' };
  afterMessageId?: string;
  visitStartsAt?: Date;
  /** The appointment a rebook run is about; carried onto its reply. */
  activityId?: string;
  /** The lead is waiting on the chat: a first contact may send inside quiet hours. */
  leadWaiting?: boolean;
  correlationId: string;
};

export type AssistantRunResult = {
  status: 'replied' | 'handed_off' | 'opted_out' | 'skipped' | 'busy';
  reason?: string;
  messageId?: string;
};

type CommandResult =
  | { ok: true; output: unknown }
  | { ok: false; error: string };

/** vocabulary_search returns full keys ("subtype.unit.apartment"); the qualify tool keeps
 * only the last segment so the model can pass the key it saw before validation. */
function lastKeySegment(value: unknown): unknown {
  return typeof value === 'string' ? value.slice(value.lastIndexOf('.') + 1) : value;
}

/** Every recorded change step since the oldest message, on the homes the card can show and the anchor, inside the scope. */
async function loadPropertySteps(
  db: Db,
  accountId: string,
  context: AssistantContext,
  scope: InventoryScope,
): Promise<PropertyChange[]> {
  if (context.messages.length === 0) return [];
  const since = new Date(Math.min(...context.messages.map((message) => message.createdAt.getTime())));
  const ids = [
    ...context.interests.map((row) => row.property_id),
    ...[...context.visits, ...context.pastVisits].flatMap((visit) => visit.propertyId === null ? [] : [visit.propertyId]),
    ...(context.lead.anchorPropertyId === null ? [] : [context.lead.anchorPropertyId]),
  ];
  const visible = await inScopeHomeIds(db, accountId, ids, scope);
  return loadPropertyChangeSteps(db, accountId, [...visible], since);
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Home lookup texts, newest first; a quoted text sits right after the message that quotes it. */
function homeLookupTexts(messages: readonly AssistantContext['messages'][number][]): string[] {
  return messages.flatMap((message) => (message.replyTo?.text
    ? [message.replyTo.text, leadWords(message)]
    : [leadWords(message)])).reverse();
}

/** Keeps the first of each home: rows equal in every field but id are one home, and a repeat takes a place from another home. */
function distinctHomes(items: unknown[], limit: number): unknown[] {
  const withoutId = (item: unknown) => {
    const copy: Record<string, unknown> = { ...recordOf(item) };
    delete copy.id;
    return copy;
  };
  const kept: unknown[] = [];
  for (const item of items) {
    const rest = withoutId(item);
    if (!kept.some((other) => isDeepStrictEqual(withoutId(other), rest))) kept.push(item);
  }
  return kept.slice(0, limit);
}

/** The slots or ranges of a find_slots payload or not_available options. */
function extractOfferPayload(value: unknown): ReplyOffers | null {
  const record = recordOf(value);
  if (record === null) return null;
  const slots = Array.isArray(record.slots) ? record.slots : undefined;
  const ranges = Array.isArray(record.ranges) ? record.ranges : undefined;
  if (slots === undefined && ranges === undefined) return null;
  return {
    ...(slots === undefined ? {} : { slots: slots as NonNullable<ReplyOffers['slots']> }),
    ...(ranges === undefined ? {} : { ranges: ranges as NonNullable<ReplyOffers['ranges']> }),
  };
}

/** What find_slots had to leave out: the lead's hours on the day searched first, or the named day itself. */
function fullFlags({ hourRangeFull, dayFull }: { hourRangeFull?: 'any' | 'day'; dayFull: boolean }) {
  return {
    ...(hourRangeFull === undefined ? {} : { hourRangeFull }),
    ...(dayFull ? { dayFull: true } : {}),
  };
}

function isEmptyOfferResult(result: unknown): boolean {
  const record = recordOf(result);
  if (record === null || record.ok !== true) return false;
  const slots = Array.isArray(record.slots) ? record.slots : [];
  const ranges = Array.isArray(record.ranges) ? record.ranges : [];
  return slots.length === 0 && ranges.length === 0;
}

/** One assistant tool-call message plus its tool result, after the stored history. */
function codeMoveMessages(
  toolCallId: string,
  toolName: string,
  input: Record<string, unknown>,
  result: unknown,
): ModelMessage[] {
  return [
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId, toolName, input }],
    },
    {
      role: 'tool',
      content: [{
        type: 'tool-result',
        toolCallId,
        toolName,
        output: { type: 'json', value: result as never },
      }],
    },
  ];
}

const qualifyToolFields = z.object({
  ...qualificationFields.shape,
  operation: z.preprocess(lastKeySegment, qualificationFields.shape.operation),
  kind: z.preprocess(lastKeySegment, qualificationFields.shape.kind),
  subtype: z.preprocess(lastKeySegment, qualificationFields.shape.subtype),
  use: z.preprocess(lastKeySegment, qualificationFields.shape.use),
});

/** property_search tool input: a full key in these fields would silently match nothing. */
const propertySearchToolInput = z.preprocess((value) => {
  const record = recordOf(value);
  if (record === null) return value;
  const copy: Record<string, unknown> = { ...record };
  for (const field of ['operation', 'kind', 'subtype', 'use']) {
    if (record[field] !== undefined) copy[field] = lastKeySegment(record[field]);
  }
  return copy;
}, propertySearch.input);

/** Names when the team is back once the lead is outside its weekly hours; no promise of an answer at that minute. */
function teamBackSentence(language: LeadLanguage, back: { startsAt: Date; timezone: string }, locale: string): string {
  const when = back.startsAt.getTime();
  return language === 'en'
    ? `The team is back ${formatDay(when, locale, back.timezone)} at ${clock(when, locale, back.timezone)}.`
    : `El equipo vuelve el ${formatDay(when, locale, back.timezone)} a las ${clock(when, locale, back.timezone)}.`;
}

function fixedHandoffLine(language: LeadLanguage, back: { startsAt: Date; timezone: string } | null, locale: string): string {
  const line = language === 'en' ? 'An agent will write to you here.' : 'Un agente te contactará.';
  return back === null ? line : `${line} ${teamBackSentence(language, back, locale)}`;
}

/** A handoff after the lead said no: no promise of contact (topic not_interested, never text matching). */
const DECLINED_LINE = {
  es: 'Entendido, gracias por avisar. Se lo paso al equipo.',
  en: 'Understood, thanks for telling us. I will let the team know.',
} as const;

/** A handoff after the lead complains about the messages or the service: an apology, no contact promise. */
const COMPLAINT_LINE = {
  es: 'Lamento las molestias. Se lo paso al equipo.',
  en: 'I am sorry about this. I will let the team know.',
} as const;

function fixedDiscardLine(language: LeadLanguage): string {
  return language === 'en'
    ? 'Thanks for letting me know. If you look for something later, we are here.'
    : 'Gracias por avisarme. Si más adelante buscas algo, aquí estamos.';
}

/**
 * The book_appointment input. An agent that allows only in-person visits keeps today's schema; one that allows
 * online meetings asks for the mode, except when online is its only mode (every booking is then online).
 */
function bookInputFor(modes: readonly string[]) {
  const base = {
    requested_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
    property_id: z.uuid().optional(),
  };
  if (!modes.includes('online') || modes.length === 1) return z.object(base);
  return z.object({ ...base, mode: MeetingMode });
}

const BOOK_DESCRIPTION = 'Reserva la visita a la hora que pide el lead; el código la ajusta a un hueco libre real. Si la visita es por un inmueble que mostraste, pasa su property_id; omitirlo usa la propiedad anclada del lead.';

function bookDescription(modes: readonly string[]): string {
  if (!modes.includes('online')) return BOOK_DESCRIPTION;
  if (modes.length === 1) {
    return `${BOOK_DESCRIPTION} Las citas de este agente son reuniones en línea: no pasa mode ni inmueble.`;
  }
  return `${BOOK_DESCRIPTION} mode in_person para una visita en el inmueble; online para una videollamada o reunión en línea, sin inmueble. La reunión se agenda sin enlace: nunca escribas uno.`;
}

/** The mode a booking takes: only an agent that allows online meetings can book one. */
function meetingModeOf(modes: readonly string[], requested: MeetingMode | undefined): MeetingMode {
  if (!modes.includes('online')) return 'in_person';
  if (modes.length === 1) return 'online';
  return requested ?? 'in_person';
}

/** A visit write the lead has not agreed to: nothing is written, the model asks again. */
const NEEDS_CONFIRMATION = {
  ok: false,
  error: 'needs_confirmation',
  message: 'El lead todavía no ha aceptado esta acción con esa fecha y hora.',
} as const;
const NEEDS_CONFIRMATION_DAY = {
  ...NEEDS_CONFIRMATION,
  hint: 'El lead nombró otro día de la semana; vuelve a leer su último mensaje.',
} as const;

/** Chat holds a ready reply at least 5s after the newest inbound the run read. */
/** Why the model calls `handoff`; `missing_fact` is saved as an open question instead of handing off. */
const HANDOFF_TRIGGERS = [
  'asks_for_person', 'financial_advice', 'complaint', 'legal', 'data_rights', 'price_negotiation',
  'financing', 'visit_booked', 'missing_fact', 'other',
] as const;

/** Cuts a kept handoff reason to 500 characters at a word end. */
function cutReason(text: string): string {
  if (text.length <= 500 || text.charAt(500) === ' ') return text.slice(0, 500).trimEnd();
  const head = text.slice(0, 500);
  const at = head.lastIndexOf(' ');
  return (at > 0 ? head.slice(0, at) : head).trimEnd();
}

const REPLY_HOLD_MS = 5_000;
/** A burst restarts at most twice, before 30s from the oldest unanswered inbound. */
const BURST_MAX_RESTARTS = 2;
const BURST_MAX_MS = 30_000;
/** Hold polling keeps stopped/expired typing and newer inbounds responsive. */
const HOLD_POLL_MS = 500;
/** A reply run hands a lead to a person when the model stays down and the lead has waited this long. */
const MODEL_OUTAGE_HANDOFF_MS = 10 * 60_000;

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** The stored name or email the edit replaced; the core save corrects only those values. */
function editContactCorrection(
  context: AssistantContext,
  edit: NonNullable<AssistantRunJob['edit']>,
): { name?: string; email?: string } {
  const edited = context.messages.find((message) => message.id === edit.messageId);
  return contactCorrectionFor(
    {
      name: context.lead.name,
      emails: context.contacts.filter((contact) => contact.kind === 'email').map((contact) => contact.value),
    },
    edit.olderTexts,
    edited?.body ?? '',
  );
}

type Generation = {
  context: AssistantContext;
  newestInbound: AssistantTurn['newestInbound'];
  replyChannel: MessageChannel;
  priceSources: PriceSources;
  modelReply: string;
  handedOff: boolean;
  handoffReason: string | null;
  handoffNote: string | null;
  missingFactReason: string | null;
  optedOut: boolean;
  booked: boolean;
  rescheduled: boolean;
  cancelled: boolean;
  sent: boolean;
  acted: boolean;
  sharedLinks: MediaLink[];
  discardReason: string | null;
  bookedSlot: VisitSlot | null;
  bookedPropertyName: string | null;
  rescheduledSlot: VisitSlot | null;
  movedBookedVisit: boolean;
  cancelledSlot: VisitSlot | null;
  optOutPending: boolean;
  refusedReason: 'lead not active' | 'lease lost' | null;
  lastOffers: ReplyOffers | null;
  movePrompt: ReplyMove | undefined;
  newestOffered: string[];
  seenHomes: Array<{ id: string; name: string }>;
  namedHomeId: string | null;
  bookedPropertyId: string | null;
};

/** One Langfuse trace per run: the main call, the visit reading and the decisions sit under it. */
export function runAssistant(
  deps: AssistantRunDeps,
  job: AssistantRunJob,
): Promise<AssistantRunResult> {
  return traceRun(`assistant.${job.purpose}`, {
    traceName: `assistant.${job.purpose}`,
    userId: job.accountId,
    sessionId: job.leadId,
    tags: [job.purpose],
    metadata: { prompt_version: REPLY_PROMPT.version },
  }, () => runAssistantTurn(deps, job));
}

async function runAssistantTurn(
  deps: AssistantRunDeps,
  job: AssistantRunJob,
): Promise<AssistantRunResult> {
  // An edit run is a reply run: same tools, guards, hold and sends. Only the answered
  // check and the inbound anchor (unansweredInboundId) stay reply-only.
  const replyLike = job.purpose === 'reply' || job.purpose === 'edit';
  const messageCategory = job.purpose === 'edit' ? 'reply' : job.purpose;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? abortableSleep;
  const signal = deps.signal;
  const systemCtx: CommandContext = {
    accountId: job.accountId,
    actor: { type: 'system', id: 'worker' },
    correlationId: job.correlationId,
  };
  const claim = await executeCommand(
    deps.db,
    'lead.assistant_claim',
    { lead_id: job.leadId, ttl_seconds: 180 },
    systemCtx,
    deps.handlers,
  ) as { run_id: string | null };
  const runId = claim.run_id;
  if (!runId) return { status: 'busy' };
  const activeRunId: string = runId;

  let openedHostTools: {
    tools: Record<string, Tool>;
    readOnly?: ReadonlySet<string>;
    close(): Promise<void>;
  } | null = null;
  try {
    // First contact has no session yet: create and pin it so the pinned goal, not the
    // null-pin defaults, governs the first message. Idempotent when it already exists.
    if (job.purpose === 'first_contact') {
      await executeCommand(deps.db, 'conversation.ensure', { lead_id: job.leadId }, systemCtx, deps.handlers);
    }
    // The pinned knobs load once per run; the pace preset then sizes the context.
    const config = await loadRunConfig(deps.db, job.accountId, job.leadId);
    const pace = resolvePace(config.knobs);
    let turn = await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
      messageLimit: pace.context_messages,
    });
    if (!turn?.context) {
      return { status: 'skipped', reason: 'lead not active' };
    }
    if (job.purpose === 'follow_up' && turn.newestMessageId !== job.afterMessageId) {
      return { status: 'skipped', reason: 'stale follow-up' };
    }
    if (
      turn.context.lead.assistantState !== 'active'
      || turn.context.lead.stage === 'trash'
      || turn.context.lead.stage === 'discarded'
    ) {
      return { status: 'skipped', reason: 'lead not active' };
    }
    if (job.purpose === 'first_contact' && turn.newestInbound !== null) {
      return { status: 'skipped', reason: 'lead wrote first' };
    }
    // The lead's inventory scope loads once per run; every read and command of the run carries it.
    const inventoryScope = await loadLeadInventoryScope(deps.db, job.accountId, job.leadId);
    const assistantCtx: CommandContext = {
      accountId: job.accountId,
      actor: { type: 'assistant', id: 'assistant' },
      scopes: ['leads:write'],
      correlationId: job.correlationId,
      inventoryScope,
      ...(job.edit === undefined ? {} : { contactCorrection: editContactCorrection(turn.context, job.edit) }),
    };
    // Reads need no lead write; the account's own vocabulary labels the tool results.
    const readCtx: CommandContext = {
      accountId: job.accountId,
      actor: { type: 'assistant', id: 'assistant' },
      scopes: ['leads:read', 'properties:read'],
      correlationId: job.correlationId,
      inventoryScope,
    };

    /** Whether a photo or voice note of the lead is still unopened (its slot is bound), set by each read. */
    let mediaUnopened = false;
    /** Reads the thread's unopened photos and voice notes; called before every generation, restarts included. */
    async function withLeadMedia(nextTurn: AssistantTurn): Promise<AssistantTurn> {
      if (deps.media === undefined) return nextTurn;
      const read = await readLeadMedia(deps.media, {
        db: deps.db,
        accountId: job.accountId,
        ctx: assistantCtx,
        handlers: deps.handlers,
        messages: nextTurn.context.messages,
        language: leadLanguageOf(liveMessages(nextTurn.context.messages), nextTurn.context.lead.language, config.knobs.language),
        ...(signal === undefined ? {} : { signal }),
        reload: async () => (await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
          messageLimit: pace.context_messages,
        }))?.context.messages ?? [],
        recordTokens: (usage) => recordTokenUsage(deps.db, systemCtx, deps.handlers, usage),
      });
      mediaUnopened = read.unopened;
      if (read.messages === nextTurn.context.messages) return nextTurn;
      return { ...nextTurn, context: { ...nextTurn.context, messages: [...read.messages] } };
    }

    // Render locale and the account's vocabulary, loaded once per run: every tool
    // result and memory fact carries the account's words.
    const me = await executeQuery(deps.db, 'account.me', {}, readCtx) as
      { account: { name: string; country: string; timezone: string } };
    // The agent's country replaces the account's for this run; null keeps the account's.
    const country = config.knobs.country ?? me.account.country;
    const renderLocale = localeForCountry(country);
    const accountCurrency = currencyOfCountry(country);
    const runReadCtx: CommandContext & { country: string } = { ...readCtx, country };
    const vocabulary = await executeQuery(deps.db, 'vocabulary.get', { locale: renderLocale }, readCtx) as
      { entries: VocabEntry[] };
    // The agent's calendar sets slots and capacity; the hours the lead reads and gets use the response timezone.
    const calendar = await loadLeadCalendar(deps.db, job.accountId, job.leadId);
    const timeZone = turn.context.responseTimezone;
    const accountTimeZone = me.account.timezone;

    /** The newest lead message says no (hint topic not_interested), set when the run's hints arrive. */
    /** A save_contact or qualify write of this run landed; a save-only edit without one is logged. */
    let savedFields = false;
    let leadDeclined = false;
    let leadComplained = false;

    type RunHandoffReply = NonNullable<CommandContext['handoffReply']>;
    type RunHandoffAnchorExtra = Partial<Pick<
      NonNullable<CommandContext['anchor']>,
      'inboundId' | 'leadEditedAt' | 'unansweredInboundId' | 'newestMessageId'
    >>;

    /** Stores a kept confirmation through the normal reply path after a takeover. */
    async function storeConfirmationReply(
      reply: RunHandoffReply,
      anchorExtra?: RunHandoffAnchorExtra,
    ): Promise<AssistantRunResult> {
      try {
        const stored = await executeCommand(deps.db, 'message.reply', {
          lead_id: job.leadId,
          ...(reply.body === undefined ? {} : { body: reply.body }),
          ...(reply.attachments === undefined ? {} : { attachments: reply.attachments }),
          ...(reply.replyToMessageId === undefined
            ? {}
            : { reply_to_message_id: reply.replyToMessageId }),
        }, {
          ...assistantCtx,
          anchor: {
            runId: activeRunId,
            requireActive: false,
            ...(anchorExtra ?? {}),
          },
          automation: {
            category: reply.category,
            ...(reply.activityId === undefined ? {} : { activityId: reply.activityId }),
          },
        }, deps.handlers) as { message_id?: string; withheld?: true };
        if (stored.withheld) return { status: 'skipped', reason: 'window closed' };
        return {
          status: 'replied',
          ...(stored.message_id === undefined ? {} : { messageId: stored.message_id }),
        };
      } catch (error) {
        if (error instanceof CommandError && error.code === 'conflict') {
          if (error.message === 'reply_anchor_changed' || error.message === 'message_anchor_changed') {
            throw error;
          }
          if (error.message === 'lease_lost') return { status: 'skipped', reason: 'lease lost' };
          if (error.message === 'lead_not_active') return { status: 'skipped', reason: 'lead not active' };
          if (error.message === 'reply_answered') return { status: 'skipped', reason: 'answered' };
          if (error.message === 'opt_out_pending') return { status: 'skipped', reason: 'opt-out pending' };
        }
        if (error instanceof CommandError) return { status: 'skipped', reason: 'lead not active' };
        throw error;
      }
    }

    /**
     * The note a person reads with the handoff: facts read after this run's writes, so a
     * visit booked in the run shows. A failed read keeps the model's note only.
     */
    async function handoffNoteFor(modelNote: string | null): Promise<string | null> {
      try {
        const fresh = await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
          messageLimit: pace.context_messages,
        });
        if (fresh === null) return modelNote;
        const lead = await executeQuery(deps.db, 'lead.get', { lead_id: job.leadId }, readCtx) as
          { questions: Array<{ missing: string; answered_at: string | null }> };
        return handoffNote(fresh.context, {
          locale: renderLocale,
          timeZone,
          labels: vocabulary.entries,
        }, {
          note: modelNote,
          questions: lead.questions.filter((question) => question.answered_at === null).map((question) => question.missing),
        });
      } catch (error) {
        console.log(JSON.stringify({
          event: 'assistant_handoff_note_failed',
          reason: error instanceof Error ? error.name : 'UnknownError',
        }));
        return modelNote;
      }
    }

    /**
     * Every handoff of a run commits in one transaction: the transition and the
     * run's final reply (or the fixed handoff line when there is no reply to send).
     * Lease loss and an inactive lead abort the transaction and end the run skipped,
     * except a run that keeps its confirmation when a person took over: that reply
     * goes out through `message.reply` without a second handoff or the fixed line.
     */
    async function commitRunHandoff(input: {
      reason: string;
      note?: string | null;
      reply?: RunHandoffReply | null;
      fallbackReply?: RunHandoffReply | null;
      keepConfirmation?: boolean;
      newestInbound?: { id: string } | null;
      anchorExtra?: RunHandoffAnchorExtra;
      allowFixedLine?: boolean;
      visitChanged?: boolean;
    }): Promise<AssistantRunResult> {
      const reply = input.reply ?? null;
      const fixedLine = (input.allowFixedLine ?? true) && replyLike;
      const lineLanguage = leadLanguageOf(liveMessages(turn?.context.messages ?? []), turn?.context.lead.language, config.knobs.language);
      const lineLocale = textLocale(lineLanguage, renderLocale);
      // A lead who said no gets no contact promise: one fixed line, no team-back sentence.
      const declined = fixedLine && leadDeclined;
      // A complaint gets an apology and no contact promise either; the not_interested line wins when both topics are present.
      const complained = fixedLine && !declined && leadComplained;
      // The team-back fact only for a person handoff that changed no visit: the lead already has the time after a booking, move or cancel.
      const nextOpen = (input.allowFixedLine ?? true) && input.visitChanged !== true && !declined && !complained
        ? await nextTeamOpenAt(deps.db, job.accountId, job.leadId, now())
        : null;
      // The team-back hour is written in the response timezone, not the calendar's.
      const back = nextOpen === null ? null : { startsAt: nextOpen.startsAt, timezone: timeZone };
      const handoffLine = fixedLine
        ? {
            body: declined
              ? (lineLanguage === 'en' ? DECLINED_LINE.en : DECLINED_LINE.es)
              : complained
                ? (lineLanguage === 'en' ? COMPLAINT_LINE.en : COMPLAINT_LINE.es)
                : fixedHandoffLine(lineLanguage, back, lineLocale),
            ...(input.newestInbound === null || input.newestInbound === undefined
              ? {}
              : { replyToMessageId: input.newestInbound.id }),
          }
        : null;
      // A model-written reply with no fixed line (follow-ups) gets the same sentence by code, once; the line already carries it.
      const handoffReply = reply !== null && handoffLine === null && back !== null
        ? {
            ...reply,
            body: reply.body
              ? `${reply.body}\n\n${teamBackSentence(lineLanguage, back, lineLocale)}`
              : teamBackSentence(lineLanguage, back, lineLocale),
          }
        : reply;
      const note = await handoffNoteFor(input.note ?? null);
      try {
        await executeCommand(deps.db, 'lead.handoff', {
          lead_id: job.leadId,
          reason: input.reason,
          ...(note === null ? {} : { note }),
        }, {
          ...assistantCtx,
          anchor: {
            runId: activeRunId,
            requireActive: true,
            ...(input.anchorExtra ?? {}),
          },
          ...(handoffReply === null ? {} : { handoffReply }),
          ...(handoffLine === null ? {} : { handoffLine }),
        }, deps.handlers);
        return { status: 'handed_off' };
      } catch (error) {
        if (error instanceof CommandError && error.code === 'conflict') {
          if (error.message === 'lease_lost') return { status: 'skipped', reason: 'lease lost' };
          if (error.message === 'lead_not_active') {
            if (
              input.keepConfirmation === true
              && input.fallbackReply !== null
              && input.fallbackReply !== undefined
            ) {
              // shortcut: a database failure while this fallback confirmation is stored loses it, because the retry skips an inactive lead and a person already has the chat; store a pending confirmation to retry it.
              return await storeConfirmationReply(input.fallbackReply, input.anchorExtra);
            }
            return { status: 'skipped', reason: 'lead not active' };
          }
        }
        throw error;
      }
    }

    // Dedupe belongs under the lease: an older event may answer the newest inbound,
    // but that inbound's own event must not produce a second reply.
    async function skipIfDone(nextTurn: AssistantTurn): Promise<AssistantRunResult | null> {
      const outbound = nextTurn.context.messages.filter((message) =>
        message.direction === 'outbound' && message.status !== 'failed' && !message.logged);
      if (job.edit !== undefined) {
        // A newer edit of the message, or a message gone out of the window, is another event's job.
        const edited = nextTurn.context.messages.find((message) => message.id === job.edit!.messageId);
        if (edited === undefined || edited.version !== job.edit.version) {
          return { status: 'skipped', reason: 'stale edit' };
        }
        // The lead deleted the edited message: no text is left to answer.
        if (edited.deletedAt) return { status: 'skipped', reason: 'deleted' };
        // A reply stored after the edit, by the assistant on a retry or by a person, already answers it.
        const editedAt = nextTurn.leadEditedAt;
        if (editedAt !== null && outbound.some((message) => message.createdAt > editedAt)) {
          return { status: 'skipped', reason: 'answered' };
        }
      }
      if (job.purpose === 'first_contact' && outbound.length > 0) {
        // A retry after the reply committed but before its chain was scheduled recovers
        // the stored reply as the anchor; the schedule idempotency key dedupes the
        // original attempt.
        return {
          status: 'skipped',
          reason: 'already contacted',
          ...(nextTurn.newestAssistantOutboundId === null
            ? {}
            : { messageId: nextTurn.newestAssistantOutboundId }),
        };
      }
      // Every inbound in the window was deleted before an answer: nothing is left to answer.
      // shortcut: a deleted inbound older than the context window is not seen, so such a run replies without an inbound; add an exists read if pilots show it.
      if (job.purpose === 'reply' && nextTurn.newestInbound === null
        && nextTurn.context.messages.some((message) => message.direction === 'inbound' && message.deletedAt)) {
        return { status: 'skipped', reason: 'deleted' };
      }
      if (job.purpose === 'reply' && nextTurn.newestInbound && nextTurn.answered) {
        // Only an assistant answer anchors the chain; a human answer must stop it.
        return {
          status: 'skipped',
          reason: 'answered',
          ...(nextTurn.assistantAnswerId === null ? {} : { messageId: nextTurn.assistantAnswerId }),
        };
      }
      return null;
    }

    const initialSkip = await skipIfDone(turn);
    if (initialSkip !== null) return initialSkip;

    const cutoff = now().getTime() - 24 * 3600_000;
    const recentAssistantReplies = await countRecentAssistantReplies(
      deps.db, job.accountId, job.leadId, new Date(cutoff),
    );
    if (recentAssistantReplies >= pace.replies_24h) {
      try {
        return await commitRunHandoff({
          reason: 'turn budget',
          newestInbound: turn.newestInbound,
          anchorExtra: {
            ...(job.purpose === 'reply' && turn.newestInbound !== null
              ? { unansweredInboundId: turn.newestInbound.id }
              : {}),
            ...(job.purpose === 'follow_up' && job.afterMessageId !== undefined
              ? { newestMessageId: job.afterMessageId }
              : {}),
          },
        });
      } catch (error) {
        if (
          error instanceof CommandError
          && error.code === 'conflict'
          && error.message === 'message_anchor_changed'
          && job.purpose === 'follow_up'
        ) {
          return { status: 'skipped', reason: 'stale follow-up' };
        }
        throw error;
      }
    }

    async function hostSessionForRun(): Promise<{
      tools: Record<string, Tool>;
      readOnly?: ReadonlySet<string>;
      close(): Promise<void>;
    } | null> {
      if (!deps.hostTools) return null;
      if (openedHostTools === null) openedHostTools = await deps.hostTools(job.accountId, config.knobs.host_servers);
      return openedHostTools;
    }

    /** Executes a deferred discard once; the flag clears so a second branch cannot repeat it. */
    async function discardPending(gen: Generation): Promise<void> {
      if (gen.discardReason === null) return;
      const reason = gen.discardReason;
      gen.discardReason = null;
      // shortcut: a failed lead.discard after the stored reply is not retried (the retry sees the lead answered), add an outbox step if pilots show lost discards.
      await executeCommand(deps.db, 'lead.discard', {
        lead_id: job.leadId,
        reason,
      }, assistantCtx, deps.handlers);
    }

    async function reloadForRestart(): Promise<
      { ok: true; turn: AssistantTurn } | { ok: false; result: AssistantRunResult }
    > {
      const reloaded = await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
        messageLimit: pace.context_messages,
      });
      if (!reloaded) return { ok: false, result: { status: 'skipped', reason: 'lead not active' } };
      if (
        reloaded.context.lead.assistantState !== 'active'
        || reloaded.context.lead.stage === 'trash'
        || reloaded.context.lead.stage === 'discarded'
      ) {
        return { ok: false, result: { status: 'skipped', reason: 'lead not active' } };
      }
      const skip = await skipIfDone(reloaded);
      if (skip !== null) return { ok: false, result: skip };
      return { ok: true, turn: await withLeadMedia(reloaded) };
    }

    /** Generation only as far as a restart needs it: fresh turn, sources, flags and tools. */
    async function generate(nextTurn: AssistantTurn): Promise<Generation> {
      const context = nextTurn.context;
      // The missed visit a run must not treat as live: the rebook's own, or a follow-up's newest visit when it is a no-show with nothing upcoming.
      const newestPast = context.pastVisits[0];
      const missedVisitStartsAt: Date | undefined = job.purpose === 'rebook'
        ? job.visitStartsAt
        : job.purpose === 'follow_up' && context.visits.length === 0 && newestPast !== undefined && newestPast.result === 'no_show'
          ? newestPast.startsAt
          : undefined;
      // Offered slot and range labels follow the lead's language, so the turn's messages decide.
      const visits = createVisitHelpers({
        db: deps.db,
        accountId: job.accountId,
        leadId: job.leadId,
        readCtx,
        calendarId: calendar.id,
        timeZone,
        locale: textLocale(leadLanguageOf(liveMessages(context.messages), context.lead.language, config.knobs.language), renderLocale),
        knobs: config.knobs,
      });
      const { newestInbound } = nextTurn;
      // The guards and the language read the live thread: a deleted message is no one's words.
      const visibleMessages = liveMessages(context.messages).filter((message) =>
        (!config.contextFrom || message.createdAt >= config.contextFrom)
        && (message.direction === 'inbound' || message.status !== 'failed'));
      // The guards read the lead's latest words: in an edit run the edited message is the last one.
      const guardMessages = job.edit === undefined ? visibleMessages : [
        ...visibleMessages.filter((message) => message.id !== job.edit!.messageId),
        ...visibleMessages.filter((message) => message.id === job.edit!.messageId),
      ];
      const replyChannel = (newestInbound?.channel
        ?? context.conversations[0]?.channel
        ?? 'chat') as MessageChannel;
      const propertySteps = await loadPropertySteps(deps.db, job.accountId, context, inventoryScope);
      // The card shows the changes since the last message the assistant or a person sent.
      const sentAt = context.messages
        .filter((message) => message.direction === 'outbound' && message.status !== 'failed')
        .map((message) => message.createdAt.getTime());
      const lastSent = sentAt.length === 0 ? null : Math.max(...sentAt);
      const propertyChanges = foldPropertyChanges(propertySteps.filter((step) =>
        lastSent !== null && step.changed_at.getTime() >= lastSent));
      const anchoredPropertyBrief = context.lead.anchorPropertyId === null
        ? null
        : await executeQuery(deps.db, 'property.brief', {
          property_id: context.lead.anchorPropertyId,
        }, runReadCtx).catch((error: unknown) => {
          if (error instanceof CommandError && error.code === 'not_found') return null;
          throw error;
        }) as object | null;

      // Every money amount a source in this attempt gave backs a price in the reply or email.
      // A restart builds fresh sources from its reloaded turn; dropped tool results are gone.
      const priceSources = createPriceSources();
      const seenHomes = new Map<string, string>();
      /** One property.brief read per home in this attempt: the briefs tell twins apart. */
      const briefs = new Map<string, Promise<unknown>>();
      const briefOf = (id: string): Promise<unknown> => {
        let brief = briefs.get(id);
        if (brief === undefined) {
          brief = runQuery('property.brief', { property_id: id })
            .then((result) => (result.ok ? result.output : null));
          briefs.set(id, brief);
        }
        return brief;
      };
      /** The lead's own record keeps a twin: a visit first, then interest, then an offer. */
      const homeRank = (id: string): number => {
        if (context.visits.some((visit) => visit.propertyId === id)
          || context.pastVisits.some((visit) => visit.propertyId === id)) return 0;
        const interest = context.interests.find((row) => row.property_id === id);
        if (interest?.interested) return 1;
        return interest?.offered ? 2 : 3;
      };
      const dropTwinRows = (rows: unknown[]) =>
        withoutTwins(rows as TwinHome[], briefOf, (home) => homeRank(home.id));
      /** A name or place match lists one home per twin group. */
      const dropTwinMentions = async (mentioned: Awaited<ReturnType<typeof findMentionedHomes>> | null) =>
        mentioned === null
          ? null
          : { ...mentioned, homes: await withoutTwins(mentioned.homes, briefOf, (home) => homeRank(home.id)) };
      async function dropTwinCard(card: LeadCard): Promise<LeadCard> {
        const viviendas = card.viviendas;
        if (viviendas === undefined) return card;
        const kept = new Set((await withoutTwins(
          viviendas.map((home) => ({ id: home.property_id, name: home.nombre ?? '' })),
          briefOf,
          (home) => homeRank(home.id),
        )).map((home) => home.id));
        return { ...card, viviendas: viviendas.filter((home) => kept.has(home.property_id)) };
      }
      priceSources.addTemariRead(anchoredPropertyBrief);
      const priceSteps = new Map<string, Array<{ from: number | null; to: number | null }>>();
      for (const step of propertySteps) {
        if (step.field !== 'price') continue;
        const key = [step.property_id, step.operation ?? '', step.rental_period ?? ''].join('|');
        priceSteps.set(key, [...(priceSteps.get(key) ?? []), {
          from: priceAmount(step.old_value),
          to: priceAmount(step.new_value),
        }]);
      }
      for (const steps of priceSteps.values()) priceSources.addPriceSteps(steps);
      priceSources.addFreeText(context.lead.context);
      priceSources.addFreeText(context.lead.qualification);
      for (const fact of context.memory) priceSources.addFreeText(fact);
      for (const answer of context.answers) priceSources.addFreeText(answer.answer);
      for (const message of context.messages) {
        // A deleted lead message is no price the lead said: its text and media give no source.
        if (message.direction === 'inbound' && message.deletedAt) continue;
        priceSources.addHistory(message.body);
        if (message.direction === 'inbound') priceSources.addLeadText(leadWords(message));
        for (const attachment of message.attachments) priceSources.addHistory(attachment.text);
      }

      const optOutPending = context.conversations.some((conversation) =>
        conversation.optOutRequestedAt !== null);
      const recordTokens = (usage: { inputTokens?: number; outputTokens?: number }) =>
        recordTokenUsage(deps.db, systemCtx, deps.handlers, usage);

      const hintsActive = replyLike && newestInbound !== null && !optOutPending;
      const decisionModel = deps.decisionModel;
      const hintPromise = hintsActive && decisionModel !== undefined
        ? tagLastMessage({
            model: decisionModel,
            messages: guardMessages,
            ...(signal === undefined ? {} : { abortSignal: signal }),
          })
        : Promise.resolve(null);
      const historyGatePromise = hintsActive
        && decisionModel !== undefined
        && context.log.length > 0
        ? refersToHistory({
            model: decisionModel,
            messages: guardMessages,
            ...(signal === undefined ? {} : { abortSignal: signal }),
          })
        : Promise.resolve(null);
      const homesPromise = hintsActive
        && decisionModel !== undefined
        && context.lead.anchorPropertyId === null
        && config.knobs.offer_scope !== 'listing'
        ? findMentionedHomes(
            deps.db,
            job.accountId,
            homeLookupTexts(guardMessages),
            3,
            accountCurrency,
            inventoryScope,
          ).then(dropTwinMentions)
        : Promise.resolve(null);
      const lastLeadMessage = job.edit !== undefined
        ? guardMessages.findLast((message) => message.direction === 'inbound')
        : newestInbound === null
          ? undefined
          : context.messages.find((message) => message.id === newestInbound.id);
      const namedHomePromise = hintsActive
        && decisionModel !== undefined
        && lastLeadMessage !== undefined
        ? findMentionedHomes(deps.db, job.accountId, homeLookupTexts([lastLeadMessage]), 3, undefined, inventoryScope).then(dropTwinMentions)
        : Promise.resolve(null);
      const [hintResult, homesResult, namedResult, historyGateResult] = await Promise.all([
        hintPromise,
        homesPromise,
        namedHomePromise,
        historyGatePromise,
      ]);
      if (hintResult !== null) await recordTokens(hintResult.usage);
      if (historyGateResult !== null) await recordTokens(historyGateResult.usage);
      const historyShown = historyGateResult?.refers === true;
      console.log(JSON.stringify({ event: 'assistant_history_gate', shown: historyShown }));
      const hintTopics = hintResult?.topics ?? [];
      leadDeclined = hintTopics.some((topic) => topic.key === 'not_interested');
      const topTopic = hintTopics.reduce<(typeof hintTopics)[number] | null>(
        (best, topic) => (best === null || topic.prob > best.prob ? topic : best), null);
      leadComplained = topTopic?.key === 'complaint';
      const homes = homesResult !== null
        && homesResult.homes.length > 0
        && hintTopics.some((topic) => HOME_TOPIC_KEYS.has(topic.key))
        ? homesResult
        : null;
      const hints = hintTopics.length > 0
        ? { topics: hintTopics, ...(homes === null ? {} : { homes }) }
        : undefined;
      let namedHomeId: string | null = null;
      if (
        namedResult !== null
        && hintTopics.some((topic) => INTEREST_TOPIC_KEYS.has(topic.key))
        && !hintTopics.some((topic) => topic.key === 'deny' || topic.key === 'not_interested')
        && namedResult.found_by === 'name'
        && namedResult.homes.length === 1
      ) {
        namedHomeId = namedResult.homes[0]!.id;
      }
      const leadLanguage = leadLanguageOf(liveMessages(context.messages), context.lead.language, config.knobs.language);
      const hostSession = optOutPending ? null : await hostSessionForRun();

      let handedOff = false;
      let handoffReason: string | null = null;
      let handoffNote: string | null = null;
      let missingFactReason: string | null = null;
      // Set by every handoff call except a missing fact: the step loop stops on it.
      let handoffEnds = false;
      let bookedActivityId: string | null = null;
      let movedBookedVisit = false;
      let optedOut = false;
      let booked = false;
      let rescheduled = false;
      let cancelled = false;
      let sent = false;
      let acted = false;
      const sharedLinks: MediaLink[] = [];
      let discardReason: string | null = null;
      let bookedSlot: VisitSlot | null = null;
      let bookedPropertyName: string | null = null;
      let bookedPropertyId: string | null = null;
      let rescheduledSlot: VisitSlot | null = null;
      let cancelledSlot: VisitSlot | null = null;
      let fatal: unknown = null;
      let refusedReason: 'lead not active' | 'lease lost' | null = null;
      let lastOffers: ReplyOffers | null = null;

      /**
       * A run that has not acted must do nothing more once the lead is not active or
       * the lease is lost. Plain read before the command call: appointment commands lock
       * the account before the lead, and locking the lead first here could deadlock.
       * shortcut: the few milliseconds left before the command's own lock are accepted.
       */
      async function refuseIfTakenOver(): Promise<boolean> {
        if (acted) return false;
        if (refusedReason !== null) return true;
        const state = await loadLeadRunState(deps.db, job.accountId, job.leadId);
        if (!state || state.assistantRunId !== activeRunId) {
          refusedReason = 'lease lost';
        } else if (
          state.assistantState !== 'active'
          || state.stage === 'trash'
          || state.stage === 'discarded'
        ) {
          refusedReason = 'lead not active';
        }
        return refusedReason !== null;
      }

      /**
       * A visit write needs the lead's yes in the newest messages. Returns the refusal
       * the tool gives, or null when the lead agreed. The check uses the decision model,
       * else the chat model (OpenAI with a base URL, or any other provider); with neither
       * nothing is checked. An error or a no answer counts as not agreed. On a rebook run
       * a yes older than the missed visit does not count: the lead must have written after it.
       */
      async function visitRefusal(action: VisitConsentAction, slot?: Slot) {
        const noReplyToMissedVisit = missedVisitStartsAt !== undefined
          && !liveMessages(context.messages).some((message) =>
            message.direction === 'inbound' && message.createdAt > missedVisitStartsAt);
        let refusal: typeof NEEDS_CONFIRMATION | typeof NEEDS_CONFIRMATION_DAY = NEEDS_CONFIRMATION;
        if (!noReplyToMissedVisit) {
          const consent = decisionModel ?? deps.consentModel;
          if (consent === undefined) return null;
          const result = await leadAgreedToVisit({
            model: consent,
            messages: guardMessages,
            action,
            now: now(),
            ...(signal === undefined ? {} : { abortSignal: signal }),
          });
          if (result !== null) await recordTokens(result.usage);
          const agreed = result?.agreed === true;
          console.log(JSON.stringify({
            event: 'assistant_visit_consent',
            action: action.kind,
            agreed,
          }));
          if (agreed) return null;
          if (result?.weekdayClash === true) refusal = NEEDS_CONFIRMATION_DAY;
        }
        if (slot === undefined) return refusal;
        // The free slot the write would take, which can differ from the hour the lead asked for.
        const slotLocale = textLocale(leadLanguageOf(visibleMessages, context.lead.language, config.knobs.language), renderLocale);
        return { ...refusal, slot: formatSlot(slot, slotLocale, action.timeZone) };
      }

    /**
     * The first write at the clock hour the lead named for another place is refused, so the
     * model converts it first. Once per run: a repeated hour goes on, a wrong reading never blocks.
     */
    function otherPlaceWrite(requestedAt: string) {
      if (otherPlaceClock === null || otherPlaceRefused) return null;
      const match = /T(\d{2}):(\d{2})$/.exec(requestedAt);
      if (match === null || Number(match[1]) !== otherPlaceClock.hour || Number(match[2]) !== otherPlaceClock.minute) return null;
      otherPlaceRefused = true;
      return {
        ok: false as const,
        error: 'other_timezone',
        hint: `Esa hora pertenece al lugar que nombró el lead: conviértela a ${timeZone} antes de agendar y dile ambas horas.`,
      };
    }

    async function runCommand(
      name: 'lead.qualify' | 'lead.contact_save' | 'appointment.book' | 'appointment.update' | 'appointment.cancel' | 'lead.handoff' | 'lead.opt_out' | 'conversation.tag',
      input: unknown,
    ): Promise<CommandResult> {
      // A discard ends the turn; no later write in the same step may land on the old stage.
      if (discardReason !== null) return { ok: false, error: 'discarded' };
      try {
        const output = await executeCommand(deps.db, name, input, assistantCtx, deps.handlers);
        if (name === 'lead.contact_save' || name === 'lead.qualify') savedFields = true;
        return { ok: true, output };
      } catch (error) {
        if (error instanceof CommandError) {
          if (name === 'lead.contact_save' && error.code === 'invalid_input' && error.message === 'contact_taken') {
            return { ok: false, error: 'contact_taken' };
          }
          return { ok: false, error: error.code };
        }
        throw error;
      }
    }

    async function runQuery(
      name: 'property.search' | 'property.brief' | 'vocabulary.search' | 'knowledge.search' | 'lead.get',
      input: unknown,
    ): Promise<CommandResult> {
      try {
        return { ok: true, output: await executeQuery(deps.db, name, input, runReadCtx) };
      } catch (error) {
        if (error instanceof CommandError) return { ok: false, error: error.code };
        throw error;
      }
    }

    /** The SDK turns a throwing execute into a tool-error part instead of throwing. */
    function guarded<A, R>(
      execute: (args: A) => Promise<R>,
    ): (args: A) => Promise<R | { ok: false; error: 'internal' }> {
      return async (args) => {
        try {
          return await execute(args);
        } catch (error) {
          if (error instanceof CommandError) throw error;
          if (fatal === null) fatal = error;
          return { ok: false, error: 'internal' };
        }
      };
    }

    /** The last find_slots result or not_available options this attempt returned. */
    function recordOffers(result: unknown): void {
      const value = recordOf(result);
      if (value === null) return;
      const payload = extractOfferPayload(value);
      if (payload !== null) {
        lastOffers = payload;
        return;
      }
      if (value.ok === false && value.error === 'not_available') {
        const options = extractOfferPayload(value.options);
        if (options !== null) lastOffers = options;
      }
    }

    /** Records a read or host tool result as a price source for the rest of the attempt. */
    function trackSource(
      definition: Tool,
      add: (value: unknown) => void,
      before?: () => boolean | Promise<boolean>,
    ): Tool {
      const execute = (definition as {
        execute?: (input: unknown, options: unknown) => Promise<unknown>;
      }).execute;
      if (typeof execute !== 'function') return definition;
      return {
        ...definition,
        execute: async (input: unknown, options: unknown) => {
          if (before !== undefined && !(await before())) {
            return { ok: false, error: 'not_active' };
          }
          const result = await execute(input, options);
          add(result);
          return result;
        },
      } as Tool;
    }

    /** Records the homes property_search and property_get of this run returned. */
    function trackHomes(definition: Tool): Tool {
      const execute = (definition as {
        execute?: (input: unknown, options: unknown) => Promise<unknown>;
      }).execute;
      if (typeof execute !== 'function') return definition;
      return {
        ...definition,
        execute: async (input: unknown, options: unknown) => {
          const result = await execute(input, options);
          const value = recordOf(result);
          if (value !== null && value.ok === true) {
            const closest = recordOf(value.closest);
            const listed = [
              ...(Array.isArray(value.items) ? value.items : []),
              ...(closest !== null && Array.isArray(closest.items) ? closest.items : []),
            ];
            for (const item of listed) {
              const row = recordOf(item);
              if (row !== null && typeof row.id === 'string' && typeof row.name === 'string') {
                seenHomes.set(row.id, row.name);
              }
            }
            const property = recordOf(value.property);
            if (property !== null && typeof property.id === 'string' && typeof property.name === 'string') {
              seenHomes.set(property.id, property.name);
            }
          }
          return result;
        },
      } as Tool;
    }

    /** Twins the lead cannot tell apart are one home in property_search results, nearest homes included. */
    function dropTwins(definition: Tool): Tool {
      const execute = (definition as {
        execute?: (input: unknown, options: unknown) => Promise<unknown>;
      }).execute;
      if (typeof execute !== 'function') return definition;
      return {
        ...definition,
        execute: async (input: unknown, options: unknown) => {
          const result = await execute(input, options);
          const value = recordOf(result);
          if (value === null || value.ok !== true || !Array.isArray(value.items)) return result;
          const closest = recordOf(value.closest);
          return {
            ...value,
            items: await dropTwinRows(value.items),
            ...(closest === null || !Array.isArray(closest.items)
              ? {}
              : { closest: { ...closest, items: await dropTwinRows(closest.items) } }),
          };
        },
      } as Tool;
    }

    /** Keeps the last offered times for both model calls and code moves. */
    function trackOffers(definition: Tool): Tool {
      const execute = (definition as {
        execute?: (input: unknown, options: unknown) => Promise<unknown>;
      }).execute;
      if (typeof execute !== 'function') return definition;
      return {
        ...definition,
        execute: async (input: unknown, options: unknown) => {
          const result = await execute(input, options);
          recordOffers(result);
          return result;
        },
      } as Tool;
    }

    /** Nearest homes for an empty inventory search: the first relaxed search with items, or none. */
    async function closestHomes(
      input: SearchInput,
      output: { items: unknown[] },
    ): Promise<{ closest?: { differs: string[]; items: unknown[]; note: string } }> {
      if (output.items.length > 0 || input.name !== undefined || config.knobs.offer_scope !== 'inventory') return {};
      const options = { qualification: context.lead.qualification, currency: accountCurrency };
      for (const relaxed of relaxedSearches(input, options)) {
        const result = await runQuery('property.search', relaxed.input);
        if (!result.ok) continue;
        const items = nearestHomes((result.output as { items: unknown[] }).items);
        if (items.length === 0) continue;
        console.log(JSON.stringify({ event: 'assistant_search_closest', differs: relaxed.differs }));
        return { closest: { differs: relaxed.differs, items, note: CLOSEST_NOTE } };
      }
      return {};
    }

    const card = await dropTwinCard(leadCard(context, {
      locale: textLocale(leadLanguageOf(liveMessages(context.messages), context.lead.language, config.knobs.language), deps.locale ?? renderLocale),
      timeZone,
      labels: vocabulary.entries,
    }, propertyChanges));
    /** Homes on record: the card's homes still available, then homes this run returned. */
    async function homesOnRecord(): Promise<Array<{ property_id: string; name: string }>> {
      const homes = new Map<string, string>();
      for (const home of card.viviendas ?? []) {
        if (home.estado === 'ya_no_disponible') continue;
        homes.set(home.property_id, home.nombre ?? seenHomes.get(home.property_id) ?? '');
      }
      for (const [id, name] of seenHomes) if (!homes.has(id)) homes.set(id, name);
      const listed = [...homes].map(([property_id, name]) => ({ property_id, name }));
      const kept = new Set((await dropTwinRows(listed.map((home) => ({ id: home.property_id, name: home.name }))))
        .map((home) => home.id));
      return listed.filter((home) => kept.has(home.property_id)).slice(0, 5);
    }

    const allTools = {
      qualify: tool({
        description: 'Guarda los datos de calificación que el lead ha confirmado.',
        inputSchema: qualifyToolFields,
        execute: guarded(async (fields) => {
          const result = await runCommand('lead.qualify', {
            lead_id: job.leadId, ...fields,
          });
          if (result.ok) {
            const inboundTexts = visibleMessages
              .filter((message) => message.direction === 'inbound')
              .map((message) => leadWords(message));
            for (const amount of [fields.budget_min, fields.budget_max]) {
              if (amount !== undefined) priceSources.addQualifiedBudget(amount, inboundTexts);
            }
          }
          return result;
        }),
      }),
      save_contact: tool({
        description: 'Guarda el nombre o el correo que el lead escribió en la conversación.',
        inputSchema: leadContactSaveFields,
        execute: guarded(async (input) => {
          const inbound = await loadLeadInboundTexts(deps.db, job.accountId, job.leadId);
          if (!contactInInbound(input, inbound)) {
            return { ok: false, error: 'not_in_messages' };
          }
          const result = await runCommand('lead.contact_save', {
            lead_id: job.leadId, ...input,
          });
          if (!result.ok) return result;
          return { ok: true, ...result.output as Record<string, unknown> };
        }),
      }),
      find_slots: tool({
        description:
          'Devuelve horarios libres para ofrecer una visita, en el modo de ofertas configurado. Para una semana o varios días usa day = primer día y days = cuántos (por ejemplo "la próxima semana" = day del lunes, days 7). Cuando more_available es true, los horarios devueltos están libres y hay más horas libres además de esas: una hora que no aparece en la lista no está ocupada por eso; si el lead nombra una hora exacta, pásala a book_appointment y solo su not_available significa que la hora está ocupada.',
        inputSchema: findSlotsInput,
        execute: guarded(async (input) => ({ ok: true, ...await visits.findSlots(input) })),
      }),
      property_search: tool({
        description:
          'Busca inmuebles disponibles del corredor. Pon en locations la zona, ciudad o colonia que mencionó el lead, una por elemento, tal como lo dijo el lead; si da la sección, inclúyela (por ejemplo "Polanco V Sección"). Si el lead menciona una casa o departamento por su nombre, pon en name el nombre completo tal como lo escribió el lead, incluidas palabras como Casa o Torre; el resultado trae name_match (exact, similar o none). Si name_match es similar, di que no encontraste ese nombre, nombra la vivienda encontrada y pregúntale si es la que busca, sin presentarla como la vivienda pedida ni pedir otros datos. Si filters_ignored es true, la vivienda existe pero no cumple los demás filtros enviados: dile al lead lo que realmente es (por ejemplo, es de venta y no está en renta), nunca que no existe. Los resultados traen etiquetas (labels), el lugar (estado, ciudad, colonia) que puedes compartir aunque la dirección sea privada, y locations con lo que se resolvió. Si no hay coincidencias, closest trae las viviendas más cercanas y differs dice qué no coincide (recámaras, precio o ubicación); no son coincidencias.',
        inputSchema: propertySearchToolInput,
        execute: guarded(async (input) => {
          // Brokers store one home twice: search wider, then drop the repeats before the cut.
          const searchLimit = Math.min(input.limit * 2, 10);
          // An empty search means "what do you have": the lead's own search goes first (so what we know orders the offer), then the search as sent fills the rest, so no home is hidden.
          const qualification = context.lead.qualification;
          const mainUse = needsMainUse(input, qualification)
            ? await mainUseOfAccount(deps.db, job.accountId, inventoryScope)
            : undefined;
          const open = openSearch(input, { qualification, currency: accountCurrency, mainUse });
          let openedOutput: { items: unknown[] } | null = null;
          let openedItems: unknown[] = [];
          if (open !== null) {
            const opened = await runQuery('property.search', { ...open, limit: searchLimit });
            openedOutput = opened.ok ? opened.output as { items: unknown[] } : null;
            openedItems = openedOutput === null ? [] : distinctHomes(openedOutput.items, input.limit);
            if (openedItems.length >= input.limit) return { ok: true, ...openedOutput, items: openedItems };
          }
          // Core builds the labels; the worker forwards the output unchanged.
          const result = await runQuery('property.search', { ...input, limit: searchLimit });
          if (!result.ok) return openedItems.length > 0 ? { ok: true, ...openedOutput, items: openedItems } : result;
          const output = result.output as {
            items: unknown[];
            locations?: unknown[];
            name_match?: 'exact' | 'similar' | 'none';
          };
          const items = distinctHomes([...openedItems, ...output.items], input.limit);
          const hasOtherFilter = Object.entries(input as Record<string, unknown>).some(
            ([key, value]) => key !== 'name' && key !== 'limit' && value !== undefined,
          );
          if (input.name === undefined || output.name_match === 'exact' || !hasOtherFilter) {
            return { ok: true, ...output, items, ...await closestHomes(input, { items }) };
          }
          // A guessed filter must not hide the named home or offer a similar name in its place.
          const retry = await runQuery('property.search', { name: input.name, limit: searchLimit });
          if (!retry.ok) return retry;
          const retryOutput = retry.output as {
            items: unknown[];
            name_match?: 'exact' | 'similar' | 'none';
          };
          if (retryOutput.name_match !== 'exact') return { ok: true, ...output, items };
          return {
            ok: true,
            ...retryOutput,
            items: distinctHomes(retryOutput.items, input.limit),
            filters_ignored: true,
          };
        }),
      }),
      property_get: tool({
        description:
          'Devuelve el detalle de un inmueble disponible por id, con etiquetas del vocabulario del corredor y el lugar (estado, ciudad, colonia), que puedes compartir aunque la dirección sea privada.',
        inputSchema: propertyBrief.input,
        execute: guarded(async ({ property_id }) => {
          // Core builds the labeled brief with privacy and active-only applied.
          const result = await runQuery('property.brief', { property_id });
          if (!result.ok) return result;
          return { ok: true, property: result.output };
        }),
      }),
      vocabulary_search: tool({
        description:
          'Mapea una palabra del lead a la clave del vocabulario (por ejemplo "recámaras" a spec.bedrooms). Envía una sola palabra o término tal como lo dijo el lead.',
        inputSchema: vocabularySearch.input.omit({ locale: true, domain: true }),
        execute: guarded(async ({ text }) => {
          const result = await runQuery('vocabulary.search', { text, locale: renderLocale });
          if (!result.ok) return result;
          const output = result.output as {
            locale: string;
            matches: Array<{ key: string; label: string }>;
          };
          // value is the key's last segment, the word the model sends back in a qualify or search input.
          const withValue = (matches: Array<{ key: string; label: string }>) =>
            matches.map((match) => ({ ...match, value: lastKeySegment(match.key) }));
          if (output.matches.length > 0) return { ok: true, ...output, matches: withValue(output.matches) };
          // A phrase like "depa departamento" matches nothing whole; retry each
          // word (up to 6) and merge by key, capped at ten like the query.
          const merged = new Map<string, { key: string; label: string }>();
          const words = [...new Set(text.split(/\s+/).filter((word) => word !== ''))].slice(0, 6);
          for (const word of words) {
            const one = await runQuery('vocabulary.search', { text: word, locale: renderLocale });
            if (!one.ok) return one;
            for (const match of (one.output as { matches: Array<{ key: string; label: string }> }).matches) {
              if (!merged.has(match.key)) merged.set(match.key, match);
            }
          }
          return {
            ok: true,
            locale: output.locale,
            matches: withValue([...merged.values()].slice(0, 10)),
          };
        }),
      }),
      knowledge_search: tool({
        description:
          'Busca en las notas del corredor (zonas, proceso de compra, créditos, mantenimiento, preguntas frecuentes). Úsala primero, antes que cualquier otra herramienta, ante cualquier pregunta que no sea un dato concreto de un inmueble (reglas del edificio, servicios, zona, costos, procesos, créditos, financiamiento, mantenimiento), antes de responder, de preguntar de vuelta, de decir que no sabes o de llamar a handoff; si una nota responde, no llames a handoff. Escribe text con palabras clave en español aunque el lead escriba en otro idioma, de 2 a 4 sinónimos y también las palabras del lead (por ejemplo "bank loan" -> "crédito hipotecario préstamo banco financiamiento bank loan"); el máximo es 200 caracteres. Usa topic solo para una queja sobre el servicio (complaint) o una pregunta legal (legal); en cualquier otro tema omítelo.',
        inputSchema: knowledgeSearch.input.omit({ limit: true }),
        execute: guarded(async ({ text, topic }) => {
          const result = await runQuery('knowledge.search', {
            text,
            ...(topic === undefined ? {} : { topic }),
          });
          if (!result.ok) return result;
          return { ok: true, notes: (result.output as { notes: unknown[] }).notes };
        }),
      }),
      // Booking resolves time in code, not in the model: the lead's requested
      // time is snapped onto real availability (docs/domains/assistant.md).
      book_appointment: tool({
        description: bookDescription(config.knobs.meeting_modes),
        inputSchema: bookInputFor(config.knobs.meeting_modes),
        execute: guarded(async (args) => {
          const { requested_at, property_id } = args;
          // Only an agent that allows online meetings reads the mode; an online meeting is never at a home.
          const bookMode = meetingModeOf(config.knobs.meeting_modes, (args as { mode?: MeetingMode }).mode);
          // A visit needs a home to go to; a lead who saw several has not chosen one yet.
          if (bookMode === 'in_person' && property_id === undefined && context.lead.anchorPropertyId === null) {
            const homes = await homesOnRecord();
            if (homes.length > 0) return { ok: false, error: 'which_home', homes };
          }
          let propertyName: string | null = null;
          if (property_id !== undefined) {
            const property = await runQuery('property.brief', { property_id });
            if (!property.ok) return { ok: false, error: 'unknown_property' };
            propertyName = (property.output as { name: string }).name;
          }
          // A visit goes only to a home the chat names: the newest message that names a home decides.
          const bookedHome = property_id ?? context.lead.anchorPropertyId;
          if (bookedHome !== null) {
            const named = await findNamedHomes(
              deps.db,
              job.accountId,
              homeLookupTexts(guardMessages),
              bookedHome,
              inventoryScope,
            );
            if (named.length > 0) {
              const homes = (await dropTwinRows(named)).slice(0, 5)
                .map((home) => ({ property_id: home.id, name: home.name }));
              return { ok: false, error: 'other_home', homes };
            }
          }
          const otherPlace = otherPlaceWrite(requested_at);
          if (otherPlace !== null) return otherPlace;
          const snapped = await visits.snapVisit(requested_at, 60);
          if (!snapped.ok) return snapped;
          const online = bookMode === 'online';
          const refusal = await visitRefusal({ kind: 'book', timeZone, startsAt: snapped.startsAt, online }, snapped);
          if (refusal !== null) return refusal;
          if (await refuseIfTakenOver()) return { ok: false, error: 'not_active' };
          const result = await runCommand('appointment.book', {
            lead_id: job.leadId,
            starts_at: snapped.startsAt.toISOString(),
            duration_minutes: 60,
            ...(property_id === undefined ? {} : { property_id }),
            ...(online ? { mode: 'online' } : {}),
          });
          if (result.ok) {
            acted = true;
            booked = true;
            bookedSlot = {
              startsAt: snapped.startsAt,
              endsAt: snapped.endsAt,
              timeZone,
              online,
              zoneTagged: timeZone !== calendar.timezone || namedOtherPlace,
            };
            bookedPropertyName = property_id === undefined
              ? (anchoredPropertyBrief as { name?: string } | null)?.name ?? null
              : propertyName;
            bookedPropertyId = property_id ?? context.lead.anchorPropertyId ?? null;
            bookedActivityId = (result.output as { activity_id: string }).activity_id;
          }
          return result;
        }),
      }),
      reschedule_appointment: tool({
        description:
          'Cambia una visita próxima del lead a otro horario; el código lo ajusta a un hueco libre real.',
        inputSchema: z.object({
          activity_id: z.uuid(),
          requested_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
        }),
        execute: guarded(async ({ activity_id, requested_at }) => {
          const visit = await visits.ownUpcomingVisit(activity_id);
          if (!visit) return { ok: false, error: 'unknown_appointment' };
          const durationMinutes = Math.round(
            (visit.endsAt.getTime() - visit.startsAt.getTime()) / 60_000,
          );
          // The move reads its times on the calendar the visit is booked on, not the agent's.
          const otherPlace = otherPlaceWrite(requested_at);
          if (otherPlace !== null) return otherPlace;
          const snapped = await visits.snapVisit(requested_at, durationMinutes, activity_id, visit);
          if (!snapped.ok) return snapped;
          if (snapped.startsAt.getTime() === visit.startsAt.getTime()) {
            return {
              ok: false,
              error: 'same_time',
              message: 'La visita ya está a esa hora; no hay nada que cambiar.',
            };
          }
          const refusal = await visitRefusal(
            { kind: 'move', timeZone, to: snapped.startsAt, online: visit.online },
            snapped,
          );
          if (refusal !== null) return refusal;
          if (await refuseIfTakenOver()) return { ok: false, error: 'not_active' };
          const result = await runCommand('appointment.update', {
            activity_id,
            starts_at: snapped.startsAt.toISOString(),
          });
          if (result.ok) {
            acted = true;
            rescheduled = true;
            const output = result.output as { starts_at: string; ends_at: string };
            const moved = {
              startsAt: new Date(output.starts_at),
              endsAt: new Date(output.ends_at),
            };
            rescheduledSlot = {
              ...moved,
              timeZone,
              online: visit.online,
              zoneTagged: timeZone !== visit.timeZone || namedOtherPlace,
            };
            // A visit booked in this run and moved in it is one confirmation: the booking at its final time.
            if (activity_id === bookedActivityId) {
              bookedSlot = rescheduledSlot;
              movedBookedVisit = true;
            }
          }
          return result;
        }),
      }),
      cancel_appointment: tool({
        description: 'Cancela una visita próxima del lead.',
        inputSchema: z.object({ activity_id: z.uuid() }),
        execute: guarded(async ({ activity_id }) => {
          const visit = await visits.ownUpcomingVisit(activity_id);
          if (!visit) return { ok: false, error: 'unknown_appointment' };
          const refusal = await visitRefusal({ kind: 'cancel', timeZone, online: visit.online });
          if (refusal !== null) return refusal;
          if (await refuseIfTakenOver()) return { ok: false, error: 'not_active' };
          const result = await runCommand('appointment.cancel', { activity_id });
          if (result.ok) {
            acted = true;
            cancelled = true;
            cancelledSlot = { ...visit, timeZone, zoneTagged: timeZone !== visit.timeZone || namedOtherPlace };
          }
          return result;
        }),
      }),
      tag_conversation: tool({
        description: 'Etiqueta la conversación para el equipo. Llámala en cuanto el lead muestre uno de estos casos: complaint = se queja del servicio; legal = asunto legal; broker = es agente o corredor que ofrece sus servicios, busca clientes o quiere colaborar; seller = tiene un inmueble propio que quiere vender o dar en renta. La etiqueta es solo para el equipo: no la menciones y sigue la conversación.',
        inputSchema: conversationTag.input.omit({ lead_id: true }),
        execute: guarded(async ({ tag }) => {
          const result = await runCommand('conversation.tag', { lead_id: job.leadId, tag });
          if (!result.ok) return result;
          return { ok: true, ...result.output as { tags: unknown[] } };
        }),
      }),
      handoff: tool({
        description: 'Pasa el lead a una persona cuando no puedes ayudar con certeza.',
        inputSchema: leadHandoff.input.omit({ lead_id: true }).extend({
          trigger: z.enum(HANDOFF_TRIGGERS).optional()
            .describe('Motivo; missing_fact = solo falta un dato que una persona debe confirmar'),
        }),
        execute: guarded(async ({ reason, note, trigger }) => {
          // A missing fact is no handoff: the reason is kept for the open question and the reply still goes out.
          // After one, a generic handoff (no trigger or other) is refused the same way; specific triggers still hand off.
          // price_negotiation and financing hand off only when the account's handoff_on holds them.
          const generic = trigger === undefined || trigger === 'other';
          const notEnabled = (trigger === 'price_negotiation' || trigger === 'financing') && !config.knobs.handoff_on.includes(trigger);
          if (trigger === 'missing_fact' || notEnabled || (generic && missingFactReason !== null)) {
            missingFactReason ??= reason;
            // The question links to the lead's newest message; with none, nothing is saved.
            if (newestInbound === null) {
              return { ok: false, error: 'missing_fact', saved: false, hint: 'El lead no escribió: no hay mensaje al que vincular la pregunta, así que no se guardó nada.' };
            }
            return { ok: false, error: 'missing_fact', saved: true };
          }
          // A visit_booked handoff needs a visit: one booked or moved in this run, or an upcoming one; otherwise the reply goes on.
          if (trigger === 'visit_booked' && !booked && !rescheduled && context.visits.length === 0) {
            return { ok: false, error: 'no_visit_booked', hint: 'El lead no tiene ninguna visita próxima agendada.' };
          }
          handoffEnds = true;
          // A discard ends the turn; no later handoff may land on the old stage.
          if (discardReason !== null) return { ok: false, error: 'discarded' };
          if (handoffReason === null) {
            handoffReason = reason;
            handoffNote = note ?? null;
          }
          handedOff = true;
          return { ok: true, output: { lead_id: job.leadId } };
        }),
      }),
      discard: tool({
        description:
          'Descarta al lead cuando el inmueble no es para él y ya no está comprando ni rentando; indica el motivo.',
        inputSchema: leadDiscard.input.omit({ lead_id: true }),
        execute: guarded(async ({ reason }) => {
          if (await refuseIfTakenOver()) return { ok: false, error: 'not_active' };
          // Deferred until the closing reply is stored: a discarded lead refuses
          // automated sends, and this run's reply is the polite close.
          discardReason = reason;
          acted = true;
          return { ok: true, output: { lead_id: job.leadId } };
        }),
      }),
      opt_out: tool({
        description: 'Registra que el lead confirmó claramente que no quiere más mensajes.',
        inputSchema: leadOptOut.input.omit({ lead_id: true }),
        execute: guarded(async () => {
          const result = await runCommand('lead.opt_out', { lead_id: job.leadId });
          if (result.ok) {
            optedOut = true;
            acted = true;
          }
          return result;
        }),
      }),
      send_email: tool({
        description:
          'Envía un correo electrónico al lead a su dirección conocida y devuelve ok, no_email o withheld.',
        inputSchema: messageSendEmail.input.omit({ lead_id: true }),
        execute: guarded(async ({ subject, body }) => {
          if (
            priceSources.unbacked(subject).length > 0
            || priceSources.unbacked(body).length > 0
          ) {
            return { ok: false, error: 'unbacked_price' };
          }
          if (refusedReason !== null && !acted) {
            return { ok: false, error: 'not_active' };
          }
          try {
            const result = await executeCommand(deps.db, 'message.send_email', {
              lead_id: job.leadId, subject, body,
            }, {
              ...assistantCtx,
              ...(acted
                ? {}
                : { anchor: { runId: activeRunId, requireActive: true } }),
            }, deps.handlers) as { withheld?: true };
            if (result.withheld) return { ok: false, reason: 'withheld' };
            sent = true;
            acted = true;
            return { ok: true };
          } catch (error) {
            if (
              error instanceof CommandError
              && error.code === 'invalid_input'
              && error.message === 'no_email'
            ) {
              return { ok: false, reason: 'no_email' };
            }
            if (
              error instanceof CommandError
              && error.code === 'conflict'
              && (error.message === 'lead_not_active' || error.message === 'lease_lost')
            ) {
              if (refusedReason === null) {
                refusedReason = error.message === 'lease_lost' ? 'lease lost' : 'lead not active';
              }
              return { ok: false, error: 'not_active' };
            }
            if (error instanceof CommandError) return { ok: false, error: error.code };
            throw error;
          }
        }),
      }),
      share_media: tool({
        description:
          'Adjunta a tu respuesta fotos, videos, páginas o archivos de un inmueble activo. Usa solo URLs que vengan en property_get o en el brief del inmueble; nunca escribas la URL en el texto.',
        inputSchema: z.object({
          property_id: z.uuid(),
          urls: z.array(MediaLink.shape.url).min(1).max(5),
        }),
        execute: guarded(async ({ property_id, urls }) => {
          const result = await runQuery('property.brief', { property_id });
          if (!result.ok) return { ok: false, error: 'unknown_media' };
          const brief = result.output as {
            media?: Array<{ type: MediaLink['type']; url: string; text?: string }>;
          };
          const available = new Map((brief.media ?? []).map((link) => [link.url, link]));
          if (urls.some((url) => !available.has(url))) {
            return { ok: false, error: 'unknown_media' };
          }
          const added = new Map<string, MediaLink>();
          for (const url of urls) {
            if (sharedLinks.some((link) => link.url === url) || added.has(url)) continue;
            const link = available.get(url)!;
            added.set(url, {
              type: link.type,
              url: link.url,
              ...(link.text === undefined ? {} : { text: link.text }),
            });
          }
          if (sharedLinks.length + added.size > 10) {
            return { ok: false, error: 'media_limit' };
          }
          sharedLinks.push(...added.values());
          return { ok: true };
        }),
      }),
      describe_media: tool({
        description:
          'Guarda qué es un enlace que el lead recibió o mandó. No puedes abrir enlaces ni ver imágenes: escribe solo lo que el lead dijo del enlace, nunca una suposición.',
        inputSchema: z.object({
          url: LeadMediaLink.shape.url,
          text: z.string().trim().min(1).max(4000),
        }),
        execute: guarded(async ({ url, text }) => {
          const located = await findNewestMessageWithMedia(
            deps.db, job.accountId, job.leadId, url,
          );
          if (!located) return { ok: false, error: 'not_found' };
          try {
            const result = await executeCommand(deps.db, 'message.media_describe', {
              message_id: located.id, url, text,
            }, assistantCtx, deps.handlers) as { message_id: string };
            return { ok: true, message_id: result.message_id };
          } catch (error) {
            if (error instanceof CommandError) {
              return {
                ok: false,
                error: error.message === 'already_described' ? 'already_described' : error.code,
              };
            }
            throw error;
          }
        }),
      }),
      ...(historyShown
        ? {
            lead_history: tool({
              description: LEAD_HISTORY_DESCRIPTION,
              inputSchema: leadHistoryInput,
              execute: guarded(async (input) => readLeadHistory({
                db: deps.db,
                ctx: readCtx,
                leadId: job.leadId,
                locale: deps.locale ?? renderLocale,
                timeZone,
              }, input)),
            }),
          }
        : {}),
      list_messages: tool({
        description:
          'Lista los mensajes más recientes de esta conversación, del más nuevo al más viejo. Un mensaje editado trae sus versiones anteriores en previous_versions.',
        inputSchema: listMessagesInput,
        execute: guarded(async (input) =>
          listMessages({
            db: deps.db, ctx: readCtx, leadId: job.leadId,
            since: config.contextFrom?.toISOString() ?? null,
            locale: renderLocale, timeZone,
          }, input)),
      }),
      search_messages: tool({
        description:
          'Busca un término en el texto de los mensajes de esta conversación. Un mensaje editado trae sus versiones anteriores en previous_versions.',
        inputSchema: searchMessagesInput,
        execute: guarded(async (input) =>
          searchMessages({
            db: deps.db, ctx: readCtx, leadId: job.leadId,
            since: config.contextFrom?.toISOString() ?? null,
            locale: renderLocale, timeZone,
          }, input)),
      }),
    };
    const READ_TOOLS = new Set([
      'find_slots', 'property_search', 'property_get', 'vocabulary_search',
      'knowledge_search', 'list_messages', 'search_messages',
    ]);
    const sourcedTools = Object.fromEntries(
      Object.entries(allTools).map(([name, definition]) => [
        name, READ_TOOLS.has(name)
          ? trackSource(definition, (value) => priceSources.addTemariRead(value))
          : definition,
      ]),
    ) as typeof allTools;
    const homeTrackedTools = {
      ...sourcedTools,
      property_search: trackHomes(dropTwins(sourcedTools.property_search)),
      property_get: trackHomes(sourcedTools.property_get),
    } as typeof sourcedTools;
    const offerTrackedTools = {
      ...homeTrackedTools,
      find_slots: trackOffers(homeTrackedTools.find_slots),
      book_appointment: trackOffers(homeTrackedTools.book_appointment),
      reschedule_appointment: trackOffers(homeTrackedTools.reschedule_appointment),
    } as typeof sourcedTools;
    // Code guard, not only a prompt rule: a non-booking goal cannot call the booking
    // tools, so the funnel's end state is real even if the model tries.
    const {
      find_slots: _slots,
      book_appointment: _book,
      reschedule_appointment: _reschedule,
      cancel_appointment: _cancel,
      ...nonBookingTools
    } = offerTrackedTools;
    const goalTools = config.knobs.goal === 'book_visit' ? offerTrackedTools : nonBookingTools;
    // A listing-scoped conversation cannot offer inventory it cannot search.
    const { property_search: _search, ...listingScopeTools } = goalTools;
    const scopedTools = config.knobs.offer_scope === 'listing' ? listingScopeTools : goalTools;
    const trackedHostTools = hostSession === null
      ? {}
      : Object.fromEntries(
          Object.entries(hostSession.tools).map(([name, definition]) => [
            name, trackSource(
              definition,
              (value) => priceSources.addHostTool(value),
              hostSession.readOnly?.has(name) === true
                ? undefined
                : async () => {
                    if (await refuseIfTakenOver()) return false;
                    acted = true;
                    return true;
                  },
            ),
          ]),
        ) as Record<string, Tool>;
    const tools = optOutPending
      ? { opt_out: offerTrackedTools.opt_out, handoff: offerTrackedTools.handoff }
      : { ...trackedHostTools, ...scopedTools };

    function executeOf(definition: Tool): (input: unknown, options: unknown) => Promise<unknown> {
      const execute = (definition as {
        execute?: (input: unknown, options: unknown) => Promise<unknown>;
      }).execute;
      if (typeof execute !== 'function') throw new Error('tool has no execute');
      return execute;
    }

    let movePrompt: ReplyMove | undefined;
    let otherTimezone = false;
    let callOtherTimezone = false;
    // The lead named another place for the hour in this run: its confirmations name the zone.
    let namedOtherPlace = false;
    // The hour the lead named for another place; a write at that same clock time is refused once.
    let otherPlaceClock: { hour: number; minute: number } | null = null;
    let otherPlaceRefused = false;
    let moveRan = false;
    let codeMessages: ModelMessage[] = [];
    const newestOutbound = [...visibleMessages]
      .reverse()
      .find((message) => message.direction === 'outbound');
    const moveTopics = hintTopics.some((topic) =>
      topic.key === 'visit' || topic.key === 'proposed_time')
      || (hintTopics.some((topic) => topic.key === 'confirm')
        && (newestOutbound?.meta.offered_times?.length ?? 0) > 0);
    const moveEligible = replyLike
      && decisionModel !== undefined
      && !optOutPending
      && config.knobs.goal === 'book_visit'
      && context.visits.length === 0
      && moveTopics;
    if (moveEligible) {
      const readingResult = await readVisitMessage({
        model: deps.model,
        messages: guardMessages,
        timeZone,
        online: config.knobs.meeting_modes.includes('online'),
        ...(signal === undefined ? {} : { abortSignal: signal }),
      });
      if (readingResult !== null) {
        await recordTokens(readingResult.usage);
        const offered = (newestOutbound?.meta.offered_times ?? [])
          .map((starts_at) => ({ starts_at }));
        // The decision call reads which offer the lead accepts; a null answer keeps the reader's own reading.
        const offerChoice = decisionModel !== undefined
          && readingResult.reading.intent === 'accepts_offer'
          && offered.length > 0
          && !readingResult.reading.several_times
          && readingResult.reading.mode !== 'call'
          && !(readingResult.reading.other_timezone && readingResult.reading.hour !== null)
          ? await chooseOffer({
            model: decisionModel,
            messages: guardMessages,
            offered: offered.map((entry) => entry.starts_at),
            timeZone,
            now: now(),
            ...(signal === undefined ? {} : { abortSignal: signal }),
          })
          : null;
        if (offerChoice !== null) await recordTokens(offerChoice.usage);
        const reading = offerChoice === null
          ? readingResult.reading
          : readingWithChoice(readingResult.reading, offerChoice.choice);
        const home: VisitMoveHome | null = context.lead.anchorPropertyId !== null
          ? { id: context.lead.anchorPropertyId, anchored: true }
          : homesResult !== null
              && homesResult.found_by === 'name'
              && homesResult.homes.length === 1
            ? { id: homesResult.homes[0]!.id, anchored: false }
            : null;
        const offeredToResolve = offerChoice?.choice.kind === 'offer'
          ? offered.slice(offerChoice.choice.index - 1, offerChoice.choice.index)
          : offered;
        const offerInDoubt = offerChoice?.choice.kind === 'unclear'
          || (offerChoice?.choice.kind === 'offer'
            && chosenOfferIsAmbiguous(readingResult.reading, { now: now(), timeZone, offered }));
        const resolved = offerInDoubt
          ? { kind: 'unclear' as const, ask: 'which_offer' as const }
          : resolveVisitTime(reading, {
            now: now(),
            timeZone,
            offered: offeredToResolve,
          });
        // Both modes and no mode said: code never books a time in person by itself; the model asks once.
        const bothModes = config.knobs.meeting_modes.includes('online') && config.knobs.meeting_modes.includes('in_person');
        const modeUnknown = bothModes && reading.mode === 'unknown' && resolved.kind === 'exact';
        const move = modeUnknown ? null : nextVisitMove({ reading, resolved, home });
        if (resolved.kind === 'unclear' && resolved.ask === 'which_timezone') otherTimezone = true;
        // A call returns before the zone check; its hour still needs converting before any tool.
        if (resolved.kind === 'call' && reading.other_timezone && reading.hour !== null) callOtherTimezone = true;
        if (reading.other_timezone && reading.hour !== null) {
          namedOtherPlace = true;
          otherPlaceClock = namedClock(reading);
        }
        if (
          resolved.kind === 'exact'
          && home === null
          && !modeUnknown
          && reading.mode !== 'online'
          && reading.intent !== 'change_visit'
          && reading.intent !== 'cancel_visit'
        ) {
          const snapped = await visits.snapVisit(resolved.requested_at, 60);
          if (!snapped.ok && !(await refuseIfTakenOver())) {
            console.log(JSON.stringify({
              event: 'assistant_visit_move',
              move: 'offer',
              resolved: resolved.kind,
            }));
            moveRan = true;
            lastOffers = snapped.options;
            const toolCallId = 'code-book';
            const input: Record<string, unknown> = { requested_at: resolved.requested_at };
            const result = { ok: false, error: 'not_available', options: snapped.options };
            codeMessages = codeMoveMessages(toolCallId, 'book_appointment', input, result);
            movePrompt = { kind: 'options' };
          }
        } else if (move !== null) {
          console.log(JSON.stringify({
            event: 'assistant_visit_move',
            move: move.move,
            resolved: resolved.kind,
          }));
          moveRan = true;
          const findSlots = executeOf(offerTrackedTools.find_slots);
          // find_slots with each input in turn until one returns times; the last one tried answers.
          const searchSlots = async (toolCallId: string, inputs: Record<string, unknown>[]) => {
            const seen = new Set<string>();
            let answer: { input: Record<string, unknown>; result: unknown; first: boolean } | null = null;
            for (const input of inputs) {
              const key = JSON.stringify(input);
              if (seen.has(key)) continue;
              seen.add(key);
              const result = await findSlots(input, { toolCallId, messages: [] });
              answer = { input, result, first: answer === null };
              if (!isEmptyOfferResult(result)) break;
            }
            return answer!;
          };
          if (move.move === 'ask') {
            const ask = move.ask;
            if (ask === 'which_day' || ask === 'which_time' || ask === 'which_hour') {
              // A which_day ask takes the last offered day only when the lead named no usable hours; with hours, the hours come first, then the default window.
              const known = ask === 'which_day'
                ? undefined
                : knownDayOf({ reading, offered, now: now(), timeZone });
              const hours = ask === 'which_day' ? hourBoundsWithoutDay(reading) : null;
              const day = hours !== null
                ? undefined
                : known ?? lastOfferedDay({ messages: visibleMessages, now: now(), timeZone });
              const dayInput = day === undefined ? {} : { day };
              const inputs = hours === null ? [dayInput, {}] : [{ ...hours }, {}];
              const toolCallId = 'code-find_slots';
              const { input, result, first } = await searchSlots(toolCallId, inputs);
              codeMessages = codeMoveMessages(toolCallId, 'find_slots', input, result);
              const hasTimes = recordOf(result)?.ok === true && !isEmptyOfferResult(result);
              const flags = fullFlags({
                hourRangeFull: hours !== null && !first ? 'any' : undefined,
                dayFull: known !== undefined && !('day' in input),
              });
              movePrompt = hasTimes
                ? { kind: 'ask', ask, freeTimes: true, ...flags }
                : { kind: 'ask', ask, ...flags };
            } else {
              movePrompt = { kind: 'ask', ask };
            }
          } else if (move.move === 'book') {
            const toolCallId = 'code-book';
            const input: Record<string, unknown> = {
              requested_at: move.requested_at,
              ...(move.property_id === undefined ? {} : { property_id: move.property_id }),
              ...(move.mode === undefined ? {} : { mode: move.mode }),
            };
            const result = await executeOf(offerTrackedTools.book_appointment)(
              input,
              { toolCallId, messages: [] },
            );
            codeMessages = codeMoveMessages(toolCallId, 'book_appointment', input, result);
            const resultRecord = recordOf(result);
            if (booked) {
              movePrompt = (bookedSlot as VisitSlot | null)?.online === true ? { kind: 'booked', online: true } : { kind: 'booked' };
            } else if (
              resultRecord?.error === 'not_available'
              && recordOf(resultRecord.options) !== null
            ) {
              movePrompt = { kind: 'options' };
            } else if (resultRecord?.error === 'needs_confirmation') {
              movePrompt = { kind: 'ask', ask: 'which_time' };
            } else {
              movePrompt = { kind: 'failed' };
            }
          } else {
            const toolCallId = 'code-find_slots';
            const lastDay = move.day === undefined
              ? lastOfferedDay({ messages: visibleMessages, now: now(), timeZone })
              : undefined;
            const day = move.day ?? lastDay;
            const daysOnly = move.days === undefined ? {} : { days: move.days };
            const dayInput: Record<string, unknown> = {
              ...(day === undefined ? {} : { day }),
              ...daysOnly,
            };
            const hours: Record<string, unknown> = {
              ...(move.from_hour === undefined ? {} : { from_hour: move.from_hour }),
              ...(move.until_hour === undefined ? {} : { until_hour: move.until_hour }),
            };
            const hasHours = move.from_hour !== undefined || move.until_hour !== undefined;
            // Hours named: the day with them, then the day alone, then the default window.
            const inputs = hasHours
              ? [{ ...dayInput, ...hours }, dayInput, {}]
              : [dayInput, {}];
            const { input, result, first } = await searchSlots(toolCallId, inputs);
            const dayFull = move.day !== undefined && !('day' in input);
            codeMessages = codeMoveMessages(toolCallId, 'find_slots', input, result);
            const resultRecord = recordOf(result);
            movePrompt = resultRecord?.ok === false
              ? { kind: 'failed' }
              : {
                kind: 'options',
                ...fullFlags({
                  hourRangeFull: hasHours && !first && !dayFull ? 'day' : undefined,
                  dayFull,
                }),
              };
          }
        }
      }
    }
    // A last message that only thanks or says goodbye gets no inventory or host reads.
    const courtesyOnly = hintsActive && !moveRan && onlyCourtesy(
      guardMessages
        .slice(guardMessages.findLastIndex((message) => message.direction === 'outbound') + 1)
        .map((message) => leadWords(message)),
      newestOutbound?.body ?? null,
    );
    if (courtesyOnly) console.log(JSON.stringify({ event: 'assistant_only_courtesy' }));
    const courtesyReads = new Set(['find_slots', 'property_search', 'property_get', 'knowledge_search']);
    const turnTools = moveRan
      ? Object.fromEntries(
          Object.entries(tools)
            .filter(([name]) => name !== 'find_slots' && name !== 'book_appointment'),
        ) as Record<string, Tool>
      : courtesyOnly
        ? Object.fromEntries(
            Object.entries(tools)
              .filter(([name]) => !courtesyReads.has(name) && hostSession?.readOnly?.has(name) !== true),
          ) as Record<string, Tool>
        : tools;

    // The cutover is a view for the model only: dedupe and the reply budget above read
    // the full stored thread, never contextFrom.
    const history = buildHistoryMessages(context, config.contextFrom, renderLocale, timeZone);
    const historyDeleted = historyHasDeleted(context, config.contextFrom);
    const agentName = context.lead.agentName ?? config.knobs.agent_name ?? null;
    const presentationTemplate = config.knobs.presentation
      ?? (agentName === null
        ? 'asistente virtual de {{account.name}}'
        : '{{agent.name}}, asistente virtual de {{account.name}}');
    const presentation = renderTemplate(presentationTemplate, {
      ...(agentName === null ? {} : { 'agent.name': agentName }),
      'account.name': me.account.name,
    });
    // A rebook or a follow-up after a no-show tells the model the missed visit is over and not rebooked, so the chat's "booked" line is not taken as live.
    const missedVisitNote: ModelMessage | null = missedVisitStartsAt !== undefined
      ? {
          role: 'user',
          content: `[Nota del sistema, no es del lead] La visita del ${new Intl.DateTimeFormat(deps.locale ?? renderLocale, {
            dateStyle: 'full',
            timeStyle: 'short',
            timeZone,
          }).format(missedVisitStartsAt)} sí estaba agendada, ya pasó y el lead no llegó.${context.visits.length === 0 ? ' Aún no hay una visita nueva.' : ''}`,
        }
      : null;
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: REPLY_PROMPT.leadData({
          now: now(),
          accountName: me.account.name,
          leadName: context.lead.name,
          presentation,
          agentName,
          qualification: context.lead.qualification,
          card,
          memory: context.memory,
          locale: deps.locale ?? renderLocale,
          timeZone,
          optOutPending,
          knobs: config.knobs,
          purpose: job.purpose,
          visitStartsAt: job.visitStartsAt,
          hostContext: context.lead.context,
          propertyBrief: anchoredPropertyBrief,
          greeted: context.greeted,
          startedBy: context.startedBy,
          calls: context.calls,
          visits: context.visits,
          ...(historyShown ? { log: context.log } : {}),
          ...(hints === undefined ? {} : { hints }),
          ...(courtesyOnly ? { courtesy: true } : {}),
        }),
      },
      ...history,
      ...codeMessages,
      ...(missedVisitNote === null ? [] : [missedVisitNote]),
    ];

    const editPrompt: EditPromptInput | undefined = job.edit === undefined ? undefined : {
      gate: job.edit.gate,
      oldText: job.edit.oldText,
      newText: context.messages.find((message) => message.id === job.edit!.messageId)?.body ?? '',
    };
    let modelReply = '';
    try {
      const completion = await propagateAttributes({
        traceName: `assistant.${job.purpose}`,
        userId: job.accountId,
        sessionId: job.leadId,
        tags: [job.purpose],
        metadata: { prompt_version: REPLY_PROMPT.version },
      }, () => generateText({
        model: deps.model,
        system: REPLY_PROMPT.system({
          now: now(),
          mediaUnopened,
          historyMarks: historyHasMarks(context, config.contextFrom),
          historyDeleted,
          accountName: me.account.name,
          leadName: context.lead.name,
          presentation,
          agentName,
          qualification: context.lead.qualification,
          memory: context.memory,
          locale: deps.locale ?? renderLocale,
          timeZone,
          leadLanguage,
          channel: replyChannel,
          optOutPending,
          ...(card.cambios === undefined ? {} : { homeChanges: true }),
          knobs: config.knobs,
          purpose: job.purpose,
          ...(editPrompt === undefined ? {} : { edit: editPrompt }),
          visitStartsAt: job.visitStartsAt,
          hostContext: context.lead.context,
          propertyBrief: anchoredPropertyBrief,
          greeted: context.greeted,
          startedBy: context.startedBy,
          ...(historyShown ? { log: context.log } : {}),
          ...(hints === undefined ? {} : { hints }),
          ...(movePrompt === undefined ? {} : { move: movePrompt }),
          ...(inventoryScopeIsEmpty(inventoryScope) ? {} : { partialInventory: true }),
          ...(otherTimezone ? { otherTimezone: true } : {}),
          ...(callOtherTimezone ? { callOtherTimezone: true } : {}),
          ...(replyLike ? { askedTwice: topicsAskedTwice(visibleMessages) } : {}),
          ...(job.purpose === 'follow_up'
            ? {
                // sentBy 'assistant' is the assistant's own send; logged rows and person sends (api_key, operator) are not.
                sentUnanswered: visibleMessages
                  .slice(visibleMessages.findLastIndex((message) => message.direction === 'inbound') + 1)
                  .filter((message) => message.direction === 'outbound' && message.sentBy.type === 'assistant')
                  .map((message) => message.body),
              }
            : {}),
        }),
        messages,
        tools: turnTools,
        abortSignal: AbortSignal.timeout(60_000),
        // The outbox owns retries; an SDK retry loop would outlive the lease.
        maxRetries: 0,
        onStepFinish: async ({ usage }) => {
          await recordTokens(usage);
        },
        stopWhen: [
          () => handoffEnds,
          hasToolCall('opt_out'),
          hasToolCall('discard'),
          isStepCount(pace.max_steps),
        ],
      }));
      modelReply = completion.text.trim();
    } catch (error) {
      // A reply the lead has waited on past the limit goes to a person; a younger one throws so the outbox retries.
      const waited = job.purpose === 'reply' && newestInbound !== null
        && now().getTime() - newestInbound.createdAt.getTime() > MODEL_OUTAGE_HANDOFF_MS;
      const status = unavailableStatus(error) ?? (waited ? retryableModelFailure(error) : null);
      if (status === null) throw error;
      handedOff = true;
      if (handoffReason === null) handoffReason = `model unavailable: ${status}`;
    }
    // The lead just read a question and wrote something else: asking it again reads as not listening.
    if (replyLike && replyChannel === 'chat' && !booked && !rescheduled && !cancelled && !handedOff) {
      // The lead already read that it was not found: saying it again reads as not listening.
      const withoutNotFound = dropRepeatedNotFound(modelReply, visibleMessages);
      if (withoutNotFound !== modelReply) {
        console.log(JSON.stringify({ event: 'assistant_repeated_not_found_dropped', lead_id: job.leadId }));
        modelReply = withoutNotFound;
      }
      modelReply = dropRepeatedQuestion(modelReply, visibleMessages);
    }

      if (fatal !== null) throw fatal;

      return {
        context,
        newestInbound,
        replyChannel,
        priceSources,
        modelReply,
        handedOff,
        handoffReason,
        handoffNote,
        missingFactReason,
        optedOut,
        booked,
        rescheduled,
        cancelled,
        sent,
        acted,
        sharedLinks,
        discardReason,
        bookedSlot,
        bookedPropertyName,
        rescheduledSlot,
        movedBookedVisit,
        cancelledSlot,
        optOutPending,
        refusedReason,
        lastOffers,
        movePrompt,
        newestOffered: newestOutbound?.meta.offered_times ?? [],
        seenHomes: [...seenHomes.entries()].map(([id, name]) => ({ id, name })),
        namedHomeId,
        bookedPropertyId,
      };
    }

    /**
     * Writes the lead's home interests in code after a reply is stored, never as a
     * model tool. A failure is logged without message text and never breaks the reply.
     */
    async function saveInterests(
      gen: Pick<Generation, 'seenHomes' | 'namedHomeId' | 'bookedPropertyId'>,
      replyBody: string | null,
    ): Promise<void> {
      const saves: Array<{ property_id: string; kind: 'offered' | 'interested' }> = [];
      if (replyBody !== null && replyBody.trim() !== '') {
        const offered: string[] = [];
        for (const home of gen.seenHomes) {
          if (offered.length >= 5) break;
          if (homeNameIn(home.name, replyBody)) offered.push(home.id);
        }
        for (const propertyId of offered) {
          saves.push({ property_id: propertyId, kind: 'offered' });
        }
      }
      const interested = new Set<string>();
      if (gen.bookedPropertyId !== null) interested.add(gen.bookedPropertyId);
      if (gen.namedHomeId !== null) interested.add(gen.namedHomeId);
      for (const propertyId of interested) {
        saves.push({ property_id: propertyId, kind: 'interested' });
      }
      for (const save of saves) {
        try {
          await executeCommand(deps.db, 'lead.interest_save', {
            lead_id: job.leadId,
            property_id: save.property_id,
            kind: save.kind,
          }, assistantCtx, deps.handlers);
        } catch (error) {
          console.log(JSON.stringify({
            event: 'assistant_interest_save_failed',
            lead_id: job.leadId,
            property_id: save.property_id,
            kind: save.kind,
            reason: error instanceof Error ? error.name : 'UnknownError',
          }));
        }
      }
    }

    /**
     * Stores the open question a run leaves for a person to confirm, in code, linked to the lead's newest
     * message. The statement comes from the reply text, else the kept reason of a refused missing_fact.
     * Called after a plain reply is stored, and before every handoff commits so the handed_off event carries
     * it. A dropped reply (unbacked claim) passes null: only the kept reason can be saved.
     */
    async function saveOpenQuestion(
      gen: Pick<Generation, 'context' | 'newestInbound' | 'seenHomes' | 'namedHomeId' | 'optedOut' | 'discardReason' | 'missingFactReason' | 'booked' | 'rescheduled' | 'cancelled'>,
      replyBody: string | null,
    ): Promise<void> {
      if (gen.newestInbound === null) return;
      if (gen.optedOut || gen.discardReason !== null) return;
      const newest = gen.newestInbound;
      const leadMessage = gen.context.messages.find((message) => message.id === newest.id);
      // A visit change makes a bare promise about the visit, so the lead's own words are no fallback statement.
      const visitChanged = gen.booked || gen.rescheduled || gen.cancelled;
      const leadText = leadMessage === undefined || visitChanged ? '' : leadWords(leadMessage);
      const text = replyBody ?? '';
      // A reply that names no missing fact keeps the reason the model gave with its refused handoff.
      const missing = (replyBody === null ? null : missingFact(replyBody, leadText))
        ?? (gen.missingFactReason === null ? null : cutReason(gen.missingFactReason));
      if (missing === null) return;
      const namedIn = (candidate: string) =>
        gen.seenHomes.filter((home) => homeNameIn(home.name, candidate));
      const named = namedIn(missing);
      // A statement that names no home is judged by the whole reply.
      const namedInReply = named.length === 0 ? namedIn(text) : [];
      const propertyId = named.length === 1
        ? named[0]!.id
        : named.length > 1
          ? null
          : namedInReply.length === 1
            ? namedInReply[0]!.id
            : namedInReply.length > 1
              ? null
              : gen.namedHomeId ?? gen.context.lead.anchorPropertyId ?? null;
      try {
        const result = await executeCommand(deps.db, 'lead.question_save', {
          lead_id: job.leadId,
          message_id: newest.id,
          missing,
          property_id: propertyId,
        }, assistantCtx, deps.handlers) as { status: string };
        if (result.status === 'saved') {
          console.log(JSON.stringify({ event: 'assistant_question_saved', lead_id: job.leadId }));
        }
      } catch (error) {
        console.log(JSON.stringify({
          event: 'assistant_question_save_failed',
          lead_id: job.leadId,
          reason: error instanceof Error ? error.name : 'UnknownError',
        }));
      }
    }

    function keepsConfirmationInHandoff(gen: Pick<
      Generation,
      'discardReason' | 'booked' | 'rescheduled' | 'cancelled' | 'sent'
    >): boolean {
      return gen.discardReason === null
        && (gen.booked || gen.rescheduled || gen.cancelled || gen.sent);
    }

    /**
     * Chat burst hold: wait 5s after the newest inbound read, poll for newer inbounds
     * and a fresh typing signal, and hold typing until the 30s burst deadline unless
     * an action executed. Restarting drops the ready reply and regenerates in this run.
     *
     * Worst case fits the 180s lease and 60s model timeout: a dropped generation can
     * only restart before oldest + 30s, and the last generation can take at most 60s
     * after that, so the run finishes by ~90s plus one short store. While the lease is
     * held, a newer message's own event gets `busy` and retries through the outbox:
     * `message.received` has no lane, and exponential backoff (2, 4, 8, 16, 32, 64s)
     * yields at most ~6 attempts in 90s and ~7 in 180s, far below the 20-attempt cap.
     */
    async function holdForBurst(
      nextTurn: AssistantTurn,
      gen: Generation,
      restarts: number,
    ): Promise<'send' | 'restart' | { skip: AssistantRunResult }> {
      const newest = gen.newestInbound!;
      const holdUntil = newest.createdAt.getTime() + REPLY_HOLD_MS;
      const deadline = (nextTurn.oldestUnansweredInboundAt ?? newest.createdAt).getTime()
        + BURST_MAX_MS;
      while (true) {
        if (signal?.aborted) throw new RetryableError('assistant hold aborted');
        const currentMs = now().getTime();
        const watch = await loadReplyWatch(deps.db, job.accountId, job.leadId, newest.id);
        if (watch.lead.assistantRunId !== activeRunId) {
          return { skip: { status: 'skipped', reason: 'lease lost' } };
        }
        // An edit of a lead message while the hold waits counts as a newer inbound.
        // A deleted newest inbound counts too: the watch then names an older one, or none.
        const newer = watch.newestInbound?.id !== newest.id
          || watch.leadEditedAt?.getTime() !== nextTurn.leadEditedAt?.getTime();
        const canRestart = !gen.acted
          && restarts < BURST_MAX_RESTARTS
          && currentMs < deadline;
        if (watch.optOutPending && !gen.optOutPending) {
          return canRestart
            ? 'restart'
            : { skip: { status: 'skipped', reason: 'opt-out pending' } };
        }
        const stageClosed = watch.lead.stage === 'trash' || watch.lead.stage === 'discarded';
        const stateInactive = watch.lead.assistantState !== 'active'
          && !keepsConfirmationInHandoff(gen);
        if (stageClosed || watch.lead.assistantState === 'opted_out' || stateInactive) {
          return { skip: { status: 'skipped', reason: 'lead not active' } };
        }
        // An edit run answers an inbound the assistant already answered; only the anchor guards it.
        if (!gen.acted && !gen.handedOff && watch.answered && job.purpose !== 'edit') {
          return { skip: { status: 'skipped', reason: 'answered' } };
        }
        if (newer && canRestart) return 'restart';
        let waitUntil = holdUntil;
        if (
          !gen.acted
          && !gen.handedOff
          && !newer
          && watch.typingUntil !== null
          && currentMs < deadline
        ) {
          const typingUntil = watch.typingUntil.getTime();
          if (typingUntil > currentMs) {
            waitUntil = Math.max(waitUntil, Math.min(typingUntil, deadline));
          }
        }
        if (waitUntil > currentMs) {
          await sleep(Math.min(waitUntil - currentMs, HOLD_POLL_MS), signal);
          continue;
        }
        return 'send';
      }
    }

    turn = await withLeadMedia(turn);
    let restarts = 0;
    while (true) {
      const gen = await generate(turn);
      // The lead-edit mark the reply was built on; the guarded sends compare it.
      const leadEditedAt = turn.leadEditedAt;
      if (gen.refusedReason !== null && !gen.acted) {
        return { status: 'skipped', reason: gen.refusedReason };
      }

      if (gen.optedOut) {
        return { status: 'opted_out' };
      }

      const chatBurst = replyLike
        && gen.replyChannel === 'chat'
        && gen.newestInbound !== null;
      if (chatBurst) {
        const decision = await holdForBurst(turn, gen, restarts);
        if (decision === 'restart') {
          restarts += 1;
          const reloaded = await reloadForRestart();
          if (!reloaded.ok) return reloaded.result;
          turn = reloaded.turn;
          continue;
        }
        if (decision !== 'send') return decision.skip;
      }

      const {
        context,
        newestInbound,
        priceSources,
        modelReply,
        handedOff,
        handoffReason,
        handoffNote,
        optedOut,
        booked,
        rescheduled,
        cancelled,
        sent,
        acted,
        sharedLinks,
        discardReason,
        bookedSlot,
        bookedPropertyName,
        rescheduledSlot,
        movedBookedVisit,
        cancelledSlot,
        optOutPending,
        lastOffers,
        movePrompt,
        newestOffered,
      } = gen;
      const burstDeadline = newestInbound === null
        ? 0
        : (turn.oldestUnansweredInboundAt ?? newestInbound.createdAt).getTime() + BURST_MAX_MS;
      const keepInHandoff = keepsConfirmationInHandoff({
        discardReason, booked, rescheduled, cancelled, sent,
      });
      const baseAnchorExtra = (): RunHandoffAnchorExtra => ({
        ...(job.purpose === 'follow_up' && job.afterMessageId !== undefined && !acted
          ? { newestMessageId: job.afterMessageId }
          : {}),
      });

      type CommitHandoffOutcome =
        | { kind: 'result'; result: AssistantRunResult }
        | { kind: 'restart' }
        | { kind: 'stale' };

      /** Shared commit loop for every handoff: guard, restart decision and stale result. */
      async function commitHandoffGuarded(input: {
        reason: string;
        note?: string | null;
        reply?: RunHandoffReply | null;
        fallbackReply?: RunHandoffReply | null;
        keepConfirmation?: boolean;
        allowFixedLine?: boolean;
        anchorExtra: (canGuard: boolean) => RunHandoffAnchorExtra;
      }): Promise<CommitHandoffOutcome> {
        let forceUnguarded = false;
        while (true) {
          const canGuard = chatBurst && !acted && !forceUnguarded
            && restarts < BURST_MAX_RESTARTS
            && now().getTime() < burstDeadline;
          try {
            const result = await commitRunHandoff({
              reason: input.reason,
              ...(input.note === undefined ? {} : { note: input.note }),
              reply: input.reply ?? null,
              fallbackReply: input.fallbackReply ?? null,
              keepConfirmation: input.keepConfirmation === true,
              ...(input.allowFixedLine === undefined
                ? {}
                : { allowFixedLine: input.allowFixedLine }),
              visitChanged: booked || rescheduled || cancelled,
              newestInbound,
              anchorExtra: input.anchorExtra(canGuard),
            });
            return { kind: 'result', result };
          } catch (error) {
            if (error instanceof CommandError && error.code === 'conflict') {
              if (error.message === 'message_anchor_changed' && job.purpose === 'follow_up') {
                return { kind: 'stale' };
              }
              if (error.message === 'reply_anchor_changed' && chatBurst) {
                if (restarts < BURST_MAX_RESTARTS && now().getTime() < burstDeadline) {
                  return { kind: 'restart' };
                }
                forceUnguarded = true;
                continue;
              }
            }
            throw error;
          }
        }
      }

      // A save-only edit writes nothing to the lead, unless the run booked, moved or cancelled a visit.
      const silentEdit = job.edit?.gate === 'save' && !booked && !rescheduled && !cancelled;
      // Confirmations of real actions are written by code from the tool result, never by the model.
      const language = leadLanguageOf(liveMessages(context.messages), context.lead.language, config.knobs.language);
      const confirmations = [
        booked && bookedSlot
          ? bookedConfirmation(bookedSlot, bookedPropertyName, renderLocale, bookedSlot.timeZone, language, bookedSlot.online, bookedSlot.zoneTagged)
          : null,
        rescheduled && rescheduledSlot && !movedBookedVisit
          ? rescheduledConfirmation(rescheduledSlot, renderLocale, rescheduledSlot.timeZone, language, rescheduledSlot.online, rescheduledSlot.zoneTagged)
          : null,
        cancelled && cancelledSlot
          ? cancelledConfirmation(cancelledSlot, renderLocale, cancelledSlot.timeZone, language, cancelledSlot.online, cancelledSlot.zoneTagged)
          : null,
      ].filter((line): line is string => line !== null);
      // An unbacked claim never reaches the lead: the model's text is dropped and a human takes over,
      // because a lead told "agendé tu visita" without a booking waits for nothing.
      // Confirmations and accepted media links ride on the handoff reply; the model's text is dropped, while accepted links still go out.
      // A save-only edit's text is read by nobody, so the checks below never see it.
      const checkedText = silentEdit ? '' : modelReply;
      const unbacked = optOutPending
        ? []
        : [
            ...unbackedClaims(checkedText, {
              booked,
              handedOff,
              optedOut,
              sent: sent || sharedLinks.length > 0,
              rescheduled,
              cancelled,
            }),
            ...(priceSources.unbacked(checkedText).length > 0 ? ['price'] : []),
          ];
      if (unbacked.length > 0) {
        // A newer inbound arriving after the hold's last check restarts instead of
        // handing off on an old reply, while a restart is still allowed.
        if (chatBurst && !acted && restarts < BURST_MAX_RESTARTS) {
          const currentMs = now().getTime();
          if (currentMs < burstDeadline) {
            const watch = await loadReplyWatch(deps.db, job.accountId, job.leadId, newestInbound!.id);
            const edited = watch.leadEditedAt?.getTime() !== turn.leadEditedAt?.getTime();
            if (watch.newestInbound?.id !== newestInbound!.id || edited) {
              restarts += 1;
              const reloaded = await reloadForRestart();
              if (!reloaded.ok) return reloaded.result;
              turn = reloaded.turn;
              continue;
            }
          }
        }
        const reason = handoffReason ?? `unbacked claim: ${unbacked.join(', ')}`;
        // The dropped reply's text is never a question; only a kept missing_fact reason is saved.
        await saveOpenQuestion(gen, null);
        const note = handoffReason !== null ? handoffNote : null;
        const confirmationsBody = confirmations.join('\n\n');
        const hasSharedLinks = sharedLinks.length > 0;
        const hasConfirmationReply = confirmationsBody !== '' || hasSharedLinks;
        const confirmationReply: RunHandoffReply | null = hasConfirmationReply
          ? {
              ...(confirmationsBody === '' ? {} : { body: confirmationsBody }),
              ...(hasSharedLinks ? { attachments: sharedLinks } : {}),
              ...(newestInbound ? { replyToMessageId: newestInbound.id } : {}),
              category: messageCategory,
              ...(job.activityId === undefined ? {} : { activityId: job.activityId }),
            }
          : null;
        const confirmationFallback: RunHandoffReply | null = hasConfirmationReply
          ? {
              ...(confirmationsBody === '' ? {} : { body: confirmationsBody }),
              ...(hasSharedLinks ? { attachments: sharedLinks } : {}),
              ...(newestInbound ? { replyToMessageId: newestInbound.id } : {}),
              category: messageCategory,
              ...(job.activityId === undefined ? {} : { activityId: job.activityId }),
            }
          : null;
        const outcome = await commitHandoffGuarded({
          reason,
          note,
          reply: confirmationReply,
          fallbackReply: confirmationFallback,
          // A run that also discards does not promise a human will write.
          allowFixedLine: discardReason === null,
          keepConfirmation: keepInHandoff,
          anchorExtra: (canGuard) => ({
            ...baseAnchorExtra(),
            ...(job.purpose === 'reply' && newestInbound !== null && !acted
              ? { unansweredInboundId: newestInbound.id }
              : {}),
            ...(canGuard ? { inboundId: newestInbound!.id, leadEditedAt } : {}),
          }),
        });
        if (outcome.kind === 'stale') {
          return { status: 'skipped', reason: 'stale follow-up' };
        }
        if (outcome.kind === 'restart') {
          restarts += 1;
          const reloaded = await reloadForRestart();
          if (!reloaded.ok) return reloaded.result;
          turn = reloaded.turn;
          continue;
        }
        if (outcome.result.status === 'skipped') return outcome.result;
        await saveInterests(gen, confirmationReply?.body ?? null);
        if (discardReason !== null) await discardPending(gen);
        return outcome.result;
      }

      // The reply lands through message.reply: every channel and service queues, then the host delivers.
      const actionReply = silentEdit ? '' : [modelReply, ...confirmations]
        .filter(function (line) { return line !== ''; })
        .join('\n\n');
      // A discard closes the thread; with no model text, code still sends a goodbye first.
      const reply = replyLike
        && discardReason !== null
        && !handedOff
        && !optedOut
        && !optOutPending
        && !silentEdit
        && actionReply === ''
        && sharedLinks.length === 0
        ? fixedDiscardLine(language)
        : actionReply;
      // A which_offer question is about the times already offered, so the reply keeps them in order.
      const askingWhichOffer = movePrompt?.kind === 'ask' && movePrompt.ask === 'which_offer';
      const offeredTimes = booked
        ? []
        : askingWhichOffer
          ? newestOffered
          : lastOffers === null
            ? []
            : offeredTimesFromReply({ reply, offers: lastOffers, timeZone });
      const hasSharedLinks = !silentEdit && sharedLinks.length > 0;
      const replied = (reply !== '' || hasSharedLinks) && !optOutPending;
      const repliedWithoutFixedLine = (actionReply !== '' || hasSharedLinks) && !optOutPending;
      let runHandoff: { reason: string; note: string | null } | null = null;
      if (handedOff && handoffReason !== null) {
        runHandoff = { reason: handoffReason, note: handoffNote };
      } else if (discardReason === null) {
        if (booked) {
          runHandoff = { reason: 'appointment booked', note: null };
        } else if (reply === '' && !hasSharedLinks && !silentEdit) {
          runHandoff = { reason: 'assistant produced no text', note: null };
        } else if (replied) {
          const repliesBefore = await countRecentAssistantReplies(
            deps.db, job.accountId, job.leadId, new Date(now().getTime() - 24 * 3600_000),
          );
          if (repliesBefore + 1 >= pace.replies_24h) {
            runHandoff = { reason: 'turn budget', note: null };
          }
        }
      }

      if (runHandoff !== null) {
        // Saved before the handoff commits, so temari.lead.handed_off.v1 carries it, booking handoffs included.
        await saveOpenQuestion(gen, replied && reply !== '' ? reply : null);
        // A proactive send that lands in the quiet hours during generation is retried, and the due
        // event defers it to the next window end; inbound replies are exempt. A booked visit or
        // a handoff sends its confirmation like a reply.
        // shortcut: the external transport delivers its queued sends without this check, add it when a real sender lands.
        if (
          replied
          && !replyLike
          && !booked
          && !rescheduled
          && !cancelled
          && !handedOff
          && nextSendableAt(now(), accountTimeZone, resolveQuietHours(config.knobs)).getTime() > now().getTime()
        ) {
          throw new RetryableError('assistant quiet hours');
        }
        const finalReply: RunHandoffReply | null = replied
          ? {
              ...(reply === '' ? {} : { body: reply }),
              ...(hasSharedLinks ? { attachments: sharedLinks } : {}),
              ...(newestInbound ? { replyToMessageId: newestInbound.id } : {}),
              category: messageCategory,
              ...(job.activityId === undefined ? {} : { activityId: job.activityId }),
            }
          : null;
        const fallbackReply: RunHandoffReply | null = repliedWithoutFixedLine
          ? {
              ...(actionReply === '' ? {} : { body: actionReply }),
              ...(hasSharedLinks ? { attachments: sharedLinks } : {}),
              ...(newestInbound ? { replyToMessageId: newestInbound.id } : {}),
              category: messageCategory,
              ...(job.activityId === undefined ? {} : { activityId: job.activityId }),
            }
          : null;
        const outcome = await commitHandoffGuarded({
          reason: runHandoff.reason,
          note: runHandoff.note,
          reply: finalReply,
          fallbackReply,
          keepConfirmation: keepInHandoff,
          // The fixed line belongs to model handoffs, model failures, dropped
          // claims and silent runs, never to a booking or budget handoff with a reply.
          allowFixedLine: discardReason === null && (handedOff || !replied),
          anchorExtra: (canGuard) => ({
            ...baseAnchorExtra(),
            ...(job.purpose === 'reply' && newestInbound !== null && !acted
              ? { unansweredInboundId: newestInbound.id }
              : {}),
            ...(canGuard ? { inboundId: newestInbound!.id, leadEditedAt } : {}),
          }),
        });
        if (outcome.kind === 'stale') {
          return { status: 'skipped', reason: 'stale follow-up' };
        }
        if (outcome.kind === 'restart') {
          restarts += 1;
          const reloaded = await reloadForRestart();
          if (!reloaded.ok) return reloaded.result;
          turn = reloaded.turn;
          continue;
        }
        if (outcome.result.status === 'skipped') return outcome.result;
        await saveInterests(gen, finalReply?.body ?? null);
        if (discardReason !== null) await discardPending(gen);
        // Only a reply stores the session this fragment lands in.
        if (booked && !handedOff && replied) {
          await executeCommand(deps.db, 'conversation.remember', {
            lead_id: job.leadId,
            fragments: ['visita agendada'],
          }, assistantCtx, deps.handlers);
        }
        return outcome.result;
      }

      let messageId: string | undefined;
      if (replied) {
        // A proactive send that lands in the quiet hours during generation is retried, and the due
        // event defers it to the next window end; inbound replies are exempt.
        // shortcut: the external transport delivers its queued sends without this check, add it when a real sender lands.
        if (
          !replyLike
          && job.leadWaiting !== true
          && !booked
          && !rescheduled
          && !cancelled
          && !handedOff
          && nextSendableAt(now(), accountTimeZone, resolveQuietHours(config.knobs)).getTime() > now().getTime()
        ) {
          throw new RetryableError('assistant quiet hours');
        }
        let anchorRestart = false;
        let forceUnguarded = false;
        while (true) {
          const canGuard = chatBurst && !acted && !forceUnguarded
            && restarts < BURST_MAX_RESTARTS
            && now().getTime() < burstDeadline;
          const anchor = {
            runId: activeRunId,
            ...(job.purpose === 'follow_up' && job.afterMessageId !== undefined && !acted
              ? { newestMessageId: job.afterMessageId }
              : {}),
            ...(job.purpose === 'reply' && newestInbound !== null && !acted
              ? { unansweredInboundId: newestInbound.id }
              : {}),
            ...(keepInHandoff ? {} : { requireActive: true }),
            ...(canGuard ? { inboundId: newestInbound!.id, leadEditedAt } : {}),
          };
          try {
            const stored = await executeCommand(deps.db, 'message.reply', {
              lead_id: job.leadId,
              ...(reply === '' ? {} : { body: reply }),
              ...(hasSharedLinks ? { attachments: sharedLinks } : {}),
              ...(newestInbound ? { reply_to_message_id: newestInbound.id } : {}),
            }, {
              ...assistantCtx,
              anchor,
              automation: {
                category: messageCategory,
                ...(job.activityId === undefined ? {} : { activityId: job.activityId }),
                ...(offeredTimes.length > 0 ? { offeredTimes } : {}),
              },
            }, deps.handlers) as { message_id?: string; withheld?: true };
            if (stored.withheld) {
              await discardPending(gen);
              return { status: 'skipped', reason: 'window closed' };
            }
            messageId = stored.message_id;
            break;
          } catch (error) {
            if (
              error instanceof CommandError
              && error.code === 'conflict'
              && error.message === 'message_anchor_changed'
              && job.purpose === 'follow_up'
            ) {
              return { status: 'skipped', reason: 'stale follow-up' };
            }
            if (
              error instanceof CommandError
              && error.code === 'conflict'
              && error.message === 'reply_anchor_changed'
              && chatBurst
            ) {
              if (restarts < BURST_MAX_RESTARTS && now().getTime() < burstDeadline) {
                anchorRestart = true;
                break;
              }
              forceUnguarded = true;
              continue;
            }
            if (error instanceof CommandError && error.code === 'conflict') {
              if (error.message === 'lease_lost') {
                return { status: 'skipped', reason: 'lease lost' };
              }
              if (error.message === 'lead_not_active') {
                return { status: 'skipped', reason: 'lead not active' };
              }
              if (error.message === 'reply_answered') {
                return { status: 'skipped', reason: 'answered' };
              }
              if (error.message === 'opt_out_pending') {
                if (
                  chatBurst && !acted
                  && restarts < BURST_MAX_RESTARTS
                  && now().getTime() < burstDeadline
                ) {
                  anchorRestart = true;
                  break;
                }
                return { status: 'skipped', reason: 'opt-out pending' };
              }
            }
            // The model chose to discard even though the reply failed: execute it before retrying.
            await discardPending(gen);
            throw error;
          }
        }
        if (anchorRestart) {
          restarts += 1;
          const reloaded = await reloadForRestart();
          if (!reloaded.ok) return reloaded.result;
          turn = reloaded.turn;
          continue;
        }
      }

      await saveInterests(gen, replied && reply !== '' ? reply : null);
      await saveOpenQuestion(gen, replied && reply !== '' ? reply : null);

      if (discardReason !== null) {
        await discardPending(gen);
        return { status: 'replied' };
      }
      if (silentEdit) {
        if (!savedFields) console.log(JSON.stringify({ event: 'assistant_edit_save_empty', lead_id: job.leadId }));
        return { status: 'skipped', reason: 'edit saved' };
      }

      return { status: 'replied', ...(messageId === undefined ? {} : { messageId }) };
    }
  } finally {
    try {
      if (openedHostTools) await openedHostTools.close();
    } finally {
      await executeCommand(
        deps.db,
        'lead.assistant_release',
        { lead_id: job.leadId, run_id: activeRunId },
        systemCtx,
        deps.handlers,
      );
    }
  }
}
