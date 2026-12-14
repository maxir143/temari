import {
  DEFAULT_ASSISTANT_KNOBS,
  leadHandoff,
  leadOptOut,
  localeForCountry,
  PACE_PRESETS,
  propertyGet,
  propertySearch,
  qualificationFields,
  SCHEDULING_PRESETS,
  vocabularySearch,
  type CommandName,
  type ModelSlot,
  type SecretProvider,
} from '@temari/contracts';
import {
  CommandError,
  countRecentAssistantReplies,
  countScheduledVisitsByUser,
  executeCommand,
  executeQuery,
  findOpenSlots,
  loadAssistantContext,
  loadAssistantTurn,
  loadConversationConfig,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import {
  APICallError,
  generateText,
  hasToolCall,
  isStepCount,
  tool,
  type LanguageModel,
  type ModelMessage,
} from 'ai';
import { z } from 'zod';
import { durableFacts } from './memory.ts';
import {
  formatRange,
  formatSlot,
  localDay,
  nextDay,
  pickOffers,
  snapRequest,
  tzOffsetMs,
  type MergedRange,
  type Slot,
} from './scheduling.ts';
import { REPLY_PROMPT } from './prompts.ts';
import { listMessages, listMessagesInput, searchMessages, searchMessagesInput } from './thread.ts';

/** Same shape as core `OpenSlot`; the type itself stays private to core. */
type OpenSlot = { userId: string; startsAt: Date; endsAt: Date };

type PropertyCard = z.infer<typeof propertySearch.output>['items'][number];
type PropertyGetOutput = z.infer<typeof propertyGet.output>;
type VocabEntry = { key: string; label: string };

/** Palabras ordinales de trimestre en español: 1er, 2do, 3er, 4to. */
const ES_QUARTER_ORDINALS = ['1er', '2do', '3er', '4to'];

/** Etiqueta lista para el modelo según precisión ("15 de marzo de 2027",
  * "marzo de 2027", "3er trimestre de 2027", "2027"; en: "March 2027",
  * "Q3 2027"). Una sola función hasta que ITER-7 la mueva a core. */
function deliveryDateLabel(date: string | null, precision: string | null, locale: string): string | undefined {
  if (!date) return undefined;
  const [year, month, day] = date.split('-').map(Number);
  if (precision === 'year') return String(year);
  if (precision === 'quarter') {
    const quarter = Math.ceil(month / 3);
    return locale.startsWith('es')
      ? `${ES_QUARTER_ORDINALS[quarter - 1]} trimestre de ${year}`
      : `Q${quarter} ${year}`;
  }
  return new Intl.DateTimeFormat(locale, precision === 'month'
    ? { month: 'long', year: 'numeric', timeZone: 'UTC' }
    : { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' },
  ).format(new Date(Date.UTC(year, month - 1, day)));
}

export type AssistantRunDeps = {
  db: Db;
  model: LanguageModel;
  modelId: string;
  // Mock-model tests and evals may omit these; the worker resolver always supplies them.
  slot?: ModelSlot;
  provider?: SecretProvider;
  locale?: 'es-MX' | 'es-ES';
  handlers?: Partial<Record<CommandName, Handler>>;
};

export type AssistantRunJob = {
  accountId: string;
  leadId: string;
  purpose: 'first_contact' | 'reply';
  correlationId: string;
};

export type AssistantRunResult = {
  status: 'replied' | 'handed_off' | 'opted_out' | 'skipped' | 'busy';
  reason?: string;
};

type CommandResult =
  | { ok: true; output: unknown }
  | { ok: false; error: string };

function errorLabel(error: unknown): string {
  const name = error instanceof Error ? error.name : 'Error';
  const status = error !== null && typeof error === 'object' && 'statusCode' in error
    && typeof error.statusCode === 'number' ? `:${error.statusCode}` : '';
  return `${name}${status}`.slice(0, 100);
}

/** Status of a model failure that will not resolve itself; null means retry. */
function unavailableStatus(error: unknown): string | null {
  if (!(error instanceof APICallError)) return null;
  const status = error.statusCode === undefined ? 'unknown' : String(error.statusCode);
  if (error.isRetryable === false) return status;
  if (error.statusCode === 401 || error.statusCode === 403) return status;
  if (error.statusCode === 429 && /insufficient_quota/i.test(error.responseBody ?? '')) {
    return status;
  }
  return null;
}

/** Instant of a local wall-clock "YYYY-MM-DDTHH:mm" in `timeZone`; the second
 * pass absorbs DST between the guess and the real offset. */
function localInstant(local: string, timeZone: string): Date {
  const asUtc = Date.parse(`${local}:00Z`);
  return new Date(asUtc - tzOffsetMs(asUtc - tzOffsetMs(asUtc, timeZone), timeZone));
}

/** Pinned knobs per run; a lead with no session yet runs the built-in defaults. */
async function loadRunConfig(db: Db, accountId: string, leadId: string) {
  try {
    return await loadConversationConfig(db, accountId, leadId);
  } catch (error) {
    if (error instanceof Error && error.message === 'conversation not found') {
      return { configId: null, version: null, knobs: DEFAULT_ASSISTANT_KNOBS, contextFrom: null };
    }
    throw error;
  }
}

export async function runAssistant(
  deps: AssistantRunDeps,
  job: AssistantRunJob,
): Promise<AssistantRunResult> {
  const systemCtx: CommandContext = {
    accountId: job.accountId,
    actor: { type: 'system', id: 'worker' },
    correlationId: job.correlationId,
  };
  const assistantCtx: CommandContext = {
    accountId: job.accountId,
    actor: { type: 'assistant', id: 'assistant' },
    scopes: ['leads:write'],
    correlationId: job.correlationId,
  };
  // Reads need no lead write; the account's own vocabulary labels the tool results.
  const readCtx: CommandContext = {
    accountId: job.accountId,
    actor: { type: 'assistant', id: 'assistant' },
    scopes: ['leads:read', 'properties:read'],
    correlationId: job.correlationId,
  };

  const claim = await executeCommand(
    deps.db,
    'lead.assistant_claim',
    { lead_id: job.leadId, ttl_seconds: 180 },
    systemCtx,
    deps.handlers,
  ) as { run_id: string | null };
  if (!claim.run_id) return { status: 'busy' };

  try {
    // The pinned knobs load once per run; the pace preset then sizes the context.
    const config = await loadRunConfig(deps.db, job.accountId, job.leadId);
    const pace = PACE_PRESETS[config.knobs.pace];
    const turn = await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
      messageLimit: pace.context_messages,
    });
    const context = turn?.context;
    if (!context || context.lead.assistantState !== 'active' || context.lead.stage === 'trash') {
      return { status: 'skipped', reason: 'lead not active' };
    }

    // Dedupe and history share one snapshot, so the reply that marks the newest
    // inbound answered was built from a history that contains it. The dedupe read
    // itself stays unbounded by pace, which only trims `context.messages`.
    const { newestInbound, answered } = turn;
    const outbound = context.messages.filter((message) =>
      message.direction === 'outbound' && message.status !== 'failed');

    // Render locale and the account's vocabulary, loaded once per run: every tool
    // result and memory fact carries the account's words.
    const me = await executeQuery(deps.db, 'account.me', {}, readCtx) as
      { account: { country: string; timezone: string } };
    const renderLocale = localeForCountry(me.account.country);
    const vocabulary = await executeQuery(deps.db, 'vocabulary.get', { locale: renderLocale }, readCtx) as
      { entries: VocabEntry[] };
    const labels = new Map(vocabulary.entries.map((entry) => [entry.key, entry.label]));
    const label = (key: string): string | undefined => labels.get(key);
    const timeZone = me.account.timezone;

    const noticeStart = () =>
      new Date(Date.now() + SCHEDULING_PRESETS[config.knobs.scheduling].notice_minutes * 60_000);

    /** Range offers need every slot of the window; one/three only the first few. */
    const rangeOffers = () =>
      config.knobs.offers === 'five' || config.knobs.offers === 'full_day';

    /** Tool payload in the offers mode's shape: discrete slots for `one`/`three`,
      * merged ranges for `five`/`full_day`. Labels in the account's locale and
      * timezone; never a `user_id` — the model picks times, not agents. */
    function offersPayload(slots: OpenSlot[], day?: string): {
      slots?: Array<{ label: string; starts_at: string }>;
      ranges?: Array<{ label: string; day: string }>;
    } {
      const mode = config.knobs.offers;
      const offers = pickOffers(slots, mode, timeZone, day ? { day } : {});
      if (mode === 'one' || mode === 'three') {
        return {
          slots: (offers as Slot[]).map((slot) => ({
            label: formatSlot(slot, renderLocale, timeZone),
            starts_at: slot.startsAt.toISOString(),
          })),
        };
      }
      return {
        ranges: (offers as MergedRange[]).map((range) => ({
          label: formatRange(range, renderLocale, timeZone),
          day: range.day,
        })),
      };
    }

    /** Scheduled appointments per agent on a local day, for the load-spreading
      * agent pick. */
    function dayVisits(dayStart: Date, dayEnd: Date): Promise<Record<string, number>> {
      return countScheduledVisitsByUser(deps.db, job.accountId, dayStart, dayEnd);
    }

    /** Start of a local day as an instant in the account timezone. */
    function dayStartOf(day: string): Date {
      return localInstant(`${day}T00:00`, timeZone);
    }

    /**
     * One/three offers name distinct start times, but many agents free at the same
     * minute can fill a fixed row limit with one time. Widen until every offer exists
     * or the search runs out of rows.
     */
    async function offerSlots(
      search: { from: Date; days: number; until?: Date; durationMinutes: number },
      day: string | undefined,
      wanted: number,
    ): Promise<OpenSlot[]> {
      for (let limit = 10; ; limit = Math.min(limit * 5, 500)) {
        const slots = await findOpenSlots(deps.db, job.accountId, { ...search, limit });
        const times = new Set(slots
          .filter((slot) => day === undefined || localDay(slot.startsAt.getTime(), timeZone) === day)
          .map((slot) => slot.startsAt.getTime()));
        if (times.size >= wanted || slots.length < limit || limit === 500) return slots;
      }
    }

    /**
     * Compaction runs after every turn and reads the state persisted at the end of it,
     * so a tool that changes a fact during the turn is captured. Safe to repeat: the
     * command skips fragments already stored.
     */
    async function compact(): Promise<void> {
      const state = await loadAssistantContext(deps.db, job.accountId, job.leadId);
      // No session means nothing to append to; the reply above creates one on first contact.
      if (!state || state.conversations.length === 0) return;
      const fragments = durableFacts(state, vocabulary.entries);
      if (fragments.length === 0) return;
      await executeCommand(deps.db, 'conversation.remember', {
        lead_id: job.leadId,
        fragments,
      }, assistantCtx, deps.handlers);
    }

    // Dedupe belongs under the lease: an older event may answer the newest inbound,
    // but that inbound's own event must not produce a second reply.
    if (job.purpose === 'first_contact' && outbound.length > 0) {
      return { status: 'skipped', reason: 'already contacted' };
    }
    if (job.purpose === 'reply' && newestInbound) {
      if (answered) {
        // Retryable: a reply that committed before the compaction step still gets its
        // facts stored on the next run, without sending a second reply.
        await compact();
        return { status: 'skipped', reason: 'answered' };
      }
    }

    const cutoff = Date.now() - 24 * 3600_000;
    const recentAssistantReplies = await countRecentAssistantReplies(
      deps.db, job.accountId, job.leadId, new Date(cutoff),
    );
    if (recentAssistantReplies >= pace.replies_24h) {
      await executeCommand(deps.db, 'lead.handoff', {
        lead_id: job.leadId,
        reason: 'turn budget',
      }, assistantCtx, deps.handlers);
      return { status: 'handed_off' };
    }

    const optOutPending = context.conversations.some((conversation) =>
      conversation.optOutRequestedAt !== null);

    let handedOff = false;
    let optedOut = false;
    let booked = false;
    let fatal: unknown = null;

    async function runCommand(
      name: 'lead.qualify' | 'appointment.book' | 'lead.handoff' | 'lead.opt_out',
      input: unknown,
    ): Promise<CommandResult> {
      try {
        return { ok: true, output: await executeCommand(deps.db, name, input, assistantCtx, deps.handlers) };
      } catch (error) {
        if (error instanceof CommandError) return { ok: false, error: error.code };
        throw error;
      }
    }

    async function runQuery(
      name: 'property.search' | 'property.get' | 'vocabulary.search',
      input: unknown,
    ): Promise<CommandResult> {
      try {
        return { ok: true, output: await executeQuery(deps.db, name, input, readCtx) };
      } catch (error) {
        if (error instanceof CommandError) return { ok: false, error: error.code };
        throw error;
      }
    }

    /** Card fields the model speaks, labelled with the account's vocabulary. */
    function cardLabels(card: {
      kind: string;
      subtype: string | null;
      use: string | null;
      delivery_stage: string | null;
      operations: ReadonlyArray<{ type: string; rental_period: string | null; price: number | null; price_on_request: boolean }>;
    }) {
      return {
        kind_label: label(`kind.${card.kind}`),
        subtype_label: card.subtype ? label(`subtype.${card.kind}.${card.subtype}`) : undefined,
        use_label: card.use ? label(`use.${card.use}`) : undefined,
        delivery_stage_label: card.delivery_stage
          ? label(`delivery_stage.${card.delivery_stage}`)
          : undefined,
        operations: card.operations.map((operation) => ({
          ...operation,
          ...(operation.price_on_request
            ? { price: null, price_label: label('operation.price_on_request') }
            : {}),
          type_label: label(`operation.${operation.type}`),
          rental_period_label: operation.rental_period
            ? label(`rental_period.${operation.rental_period}`)
            : undefined,
        })),
      };
    }

    /** Full property detail for the model; a private address and coordinates
      * never leave this function (docs/domains/assistant.md). */
    function propertyForModel(found: PropertyGetOutput) {
      return {
        id: found.id,
        name: found.name,
        kind_label: label(`kind.${found.kind}`),
        subtype_label: found.subtype ? label(`subtype.${found.kind}.${found.subtype}`) : undefined,
        use_label: found.use ? label(`use.${found.use}`) : undefined,
        description: found.description,
        // Code guard: a private address travels as no location at all.
        ...(found.location.address_private || found.location.address === null
          ? {}
          : { location: { address: found.location.address } }),
        delivery: found.delivery === null ? null : {
          stage: found.delivery.stage,
          delivery_stage_label: label(`delivery_stage.${found.delivery.stage}`),
          date: found.delivery.date,
          date_precision: found.delivery.date_precision,
          date_label: deliveryDateLabel(found.delivery.date, found.delivery.date_precision, renderLocale),
          finish: found.delivery.finish,
          finish_label: found.delivery.finish ? label(`finish.${found.delivery.finish}`) : undefined,
        },
        financials: {
          operations: found.financials.operations.map((operation) => ({
            type: operation.type,
            type_label: label(`operation.${operation.type}`),
            price: operation.price_on_request ? null : operation.price,
            price_on_request: operation.price_on_request,
            ...(operation.price_on_request
              ? { price_label: label('operation.price_on_request') }
              : {}),
            currency: operation.currency,
            price_basis: operation.price_basis,
            rental_period: operation.rental_period,
            rental_period_label: operation.rental_period
              ? label(`rental_period.${operation.rental_period}`)
              : undefined,
            includes: operation.includes.map((item) => label(`includes.${item}`) ?? item),
            financing: operation.financing.map((item) => label(`financing.${item}`) ?? item),
            terms: operation.terms,
          })),
          charges: found.financials.charges.map((charge) => ({
            kind: charge.kind,
            kind_label: label(`charge.${charge.kind}`) ?? charge.kind,
            amount: charge.amount,
            currency: charge.currency,
            period: charge.period,
            period_label: label(`charge_period.${charge.period}`) ?? charge.period,
            operation: charge.operation,
          })),
        },
        specs: found.specs.map((spec) => ({
          key: spec.key,
          label: label(`spec.${spec.key}`) ?? spec.key,
          value: typeof spec.value === 'string'
            ? label(`spec.${spec.key}.${spec.value}`) ?? spec.value
            : spec.value,
          unit: spec.unit,
        })),
        rollup: found.rollup,
      };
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

    const allTools = {
      qualify: tool({
        description: 'Guarda los datos de calificación que el lead ha confirmado.',
        inputSchema: qualificationFields,
        execute: guarded(async (fields) => runCommand('lead.qualify', {
          lead_id: job.leadId, ...fields,
        })),
      }),
      find_slots: tool({
        description:
          'Devuelve horarios libres de los agentes para ofrecer una visita, en el modo de ofertas configurado.',
        inputSchema: z.object({
          days: z.int().min(1).max(14).optional(),
          day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        }),
        execute: guarded(async ({ days, day }) => {
          // A day-scoped search must reach that day: core applies the row limit
          // before the day filter, so earlier days would otherwise starve it. The
          // window ends at the next local midnight, so a 25-hour DST day keeps its
          // last hour.
          const from = day
            ? new Date(Math.max(dayStartOf(day).getTime(), noticeStart().getTime()))
            : noticeStart();
          const until = day ? dayStartOf(nextDay(day)) : null;
          const slots = rangeOffers()
            ? await findOpenSlots(deps.db, job.accountId, {
                from, days: days ?? 7, durationMinutes: 60, limit: 500,
                ...(until ? { until } : {}),
              })
            : await offerSlots(
                {
                  from, days: day ? 2 : days ?? 7, durationMinutes: 60,
                  ...(until ? { until } : {}),
                },
                day,
                config.knobs.offers === 'one' ? 1 : 3,
              );
          return { ok: true, ...offersPayload(slots, day) };
        }),
      }),
      property_search: tool({
        description:
          'Busca inmuebles disponibles del corredor. Los resultados traen etiquetas (labels) del vocabulario del corredor.',
        inputSchema: propertySearch.input,
        execute: guarded(async (input) => {
          const result = await runQuery('property.search', input);
          if (!result.ok) return result;
          const items = (result.output as { items: PropertyCard[] }).items;
          return { ok: true, items: items.map((card) => ({ ...card, ...cardLabels(card) })) };
        }),
      }),
      property_get: tool({
        description:
          'Devuelve el detalle de un inmueble disponible por id, con etiquetas del vocabulario del corredor.',
        inputSchema: propertyGet.input,
        execute: guarded(async ({ property_id }) => {
          const result = await runQuery('property.get', { property_id });
          if (!result.ok) return result;
          const found = result.output as PropertyGetOutput;
          // The lead-facing assistant reads active inventory only, like property.search.
          if (!found.active) return { ok: false, error: 'not_found' };
          return { ok: true, property: propertyForModel(found) };
        }),
      }),
      vocabulary_search: tool({
        description:
          'Mapea una palabra del lead a la clave del vocabulario (por ejemplo "recámaras" a spec.bedrooms).',
        inputSchema: vocabularySearch.input.omit({ locale: true }),
        execute: guarded(async ({ text, domain }) => {
          const result = await runQuery('vocabulary.search', { text, domain, locale: renderLocale });
          if (!result.ok) return result;
          return { ok: true, ...result.output as { locale: string; matches: Array<{ key: string; label: string }> } };
        }),
      }),
      // Booking resolves time in code, not in the model: the lead's requested
      // time is snapped onto real availability (docs/domains/assistant.md).
      book_appointment: tool({
        description:
          'Reserva la visita a la hora que pide el lead; el código la ajusta a un hueco libre real.',
        inputSchema: z.object({
          requested_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
        }),
        execute: guarded(async ({ requested_at }) => {
          const requested = localInstant(requested_at, timeZone);
          const day = requested_at.slice(0, 10);
          const dayStart = dayStartOf(day);
          // Probes reach −15 and +60 min, so the snap window opens an hour earlier.
          const snapFrom = new Date(Math.max(
            requested.getTime() - 3_600_000,
            noticeStart().getTime(),
          ));
          const slots = await findOpenSlots(deps.db, job.accountId, {
            from: snapFrom,
            days: 1,
            durationMinutes: 60,
            limit: 500,
          });
          // The snap can land on the next local day (23:45 → 00:00), so the load
          // spread counts the booked day, not the requested one.
          const probe = snapRequest(requested, slots, 60);
          const snappedDay = probe ? localDay(probe.startsAt.getTime(), timeZone) : null;
          const snapped = probe && snappedDay
            ? snapRequest(requested, slots, 60, await dayVisits(
                dayStartOf(snappedDay), dayStartOf(nextDay(snappedDay)),
              ))
            : null;
          if (!snapped) {
            // Nothing fits: the day's offers (or the next day's) give the model
            // real alternatives to offer again.
            const daySlots = await findOpenSlots(deps.db, job.accountId, {
              from: new Date(Math.max(dayStart.getTime(), noticeStart().getTime())),
              days: 3,
              durationMinutes: 60,
              limit: 500,
            });
            let options = offersPayload(daySlots, day);
            const empty = config.knobs.offers === 'one' || config.knobs.offers === 'three'
              ? (options.slots ?? []).length === 0
              : (options.ranges ?? []).length === 0;
            if (empty) options = offersPayload(daySlots, nextDay(day));
            return { ok: false, error: 'not_available', options };
          }
          const result = await runCommand('appointment.book', {
            lead_id: job.leadId,
            user_id: snapped.userId,
            starts_at: snapped.startsAt.toISOString(),
            duration_minutes: 60,
          });
          if (result.ok) booked = true;
          return result;
        }),
      }),
      handoff: tool({
        description: 'Pasa el lead a una persona cuando no puedes ayudar con certeza.',
        inputSchema: leadHandoff.input.omit({ lead_id: true }),
        execute: guarded(async ({ reason }) => {
          const result = await runCommand('lead.handoff', { lead_id: job.leadId, reason });
          if (result.ok) handedOff = true;
          return result;
        }),
      }),
      opt_out: tool({
        description: 'Registra que el lead confirmó claramente que no quiere más mensajes.',
        inputSchema: leadOptOut.input.omit({ lead_id: true }),
        execute: guarded(async () => {
          const result = await runCommand('lead.opt_out', { lead_id: job.leadId });
          if (result.ok) optedOut = true;
          return result;
        }),
      }),
      list_messages: tool({
        description:
          'Lista los mensajes más recientes de esta conversación, del más nuevo al más viejo.',
        inputSchema: listMessagesInput,
        execute: guarded(async (input) =>
          listMessages({
            db: deps.db, ctx: readCtx, leadId: job.leadId,
            since: config.contextFrom?.toISOString() ?? null,
          }, input)),
      }),
      search_messages: tool({
        description:
          'Busca un término en el texto de los mensajes de esta conversación.',
        inputSchema: searchMessagesInput,
        execute: guarded(async (input) =>
          searchMessages({
            db: deps.db, ctx: readCtx, leadId: job.leadId,
            since: config.contextFrom?.toISOString() ?? null,
          }, input)),
      }),
    };
    // Code guard, not only a prompt rule: a non-booking goal cannot call the booking
    // tools, so the funnel's end state is real even if the model tries.
    const { find_slots: _slots, book_appointment: _book, ...nonBookingTools } = allTools;
    const goalTools = config.knobs.goal === 'book_visit' ? allTools : nonBookingTools;
    const tools = optOutPending
      ? { opt_out: allTools.opt_out, handoff: allTools.handoff }
      : goalTools;

    // The cutover is a view for the model only: dedupe and the reply budget above read
    // the full stored thread, never contextFrom.
    const visibleHistory = context.messages
      .filter((message) => !config.contextFrom || message.createdAt >= config.contextFrom)
      .filter((message) => message.direction === 'inbound' || message.status !== 'failed');
    const history: ModelMessage[] = visibleHistory.length === 0
      ? [{
          role: 'user',
          // Stored thread, not the filtered window: a window of only failed
          // outbounds still counts as a conversation in progress.
          content: context.storedMessageCount === 0
            ? '(nuevo lead, primer contacto)'
            : '(la conversación continúa; usa la memoria)',
        }]
      : visibleHistory.map((message) => ({
          role: message.direction === 'inbound' ? 'user' as const : 'assistant' as const,
          content: message.body.slice(0, 2000),
        }));
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: REPLY_PROMPT.leadData({
          now: new Date(),
          leadName: context.lead.name,
          qualification: context.lead.qualification,
          memory: context.memory,
          locale: deps.locale ?? renderLocale,
          timeZone: me.account.timezone,
          optOutPending,
          knobs: config.knobs,
        }),
      },
      ...history,
    ];

    const startedAt = Date.now();
    const recordCall = async (outcome: 'ok' | 'error', error: string | null, tokens?: {
      inputTokens?: number;
      outputTokens?: number;
    }) => {
      await executeCommand(deps.db, 'model_call.record', {
        lead_id: job.leadId,
        purpose: job.purpose,
        model: deps.modelId,
        slot: deps.slot ?? 'chat',
        provider: deps.provider ?? 'openai',
        prompt_version: REPLY_PROMPT.version,
        input_tokens: tokens?.inputTokens ?? 0,
        output_tokens: tokens?.outputTokens ?? 0,
        latency_ms: Math.max(0, Date.now() - startedAt),
        outcome,
        error,
      }, systemCtx, deps.handlers);
    };
    let inputTokens = 0;
    let outputTokens = 0;
    const recordError = async (error: unknown) => {
      try {
        await recordCall('error', errorLabel(error), { inputTokens, outputTokens });
      } catch {
        console.log(JSON.stringify({ event: 'model_call.record_failed' }));
      }
    };
    const recordOk = async (usage: { inputTokens?: number; outputTokens?: number }) => {
      try {
        await recordCall('ok', null, usage);
      } catch {
        console.log(JSON.stringify({ event: 'model_call.record_failed' }));
      }
    };

    let completion;
    try {
      completion = await generateText({
        model: deps.model,
        system: REPLY_PROMPT.system({
          now: new Date(),
          leadName: context.lead.name,
          qualification: context.lead.qualification,
          memory: context.memory,
          locale: deps.locale ?? renderLocale,
          timeZone: me.account.timezone,
          optOutPending,
          knobs: config.knobs,
        }),
        messages,
        tools,
        abortSignal: AbortSignal.timeout(60_000),
        // The outbox owns retries; an SDK retry loop would outlive the lease.
        maxRetries: 0,
        onStepFinish: ({ usage }) => {
          inputTokens += usage.inputTokens ?? 0;
          outputTokens += usage.outputTokens ?? 0;
        },
        stopWhen: [
          hasToolCall('handoff'),
          hasToolCall('opt_out'),
          isStepCount(pace.max_steps),
        ],
      });
    } catch (error) {
      await recordError(error);
      const status = unavailableStatus(error);
      if (status !== null) {
        await executeCommand(deps.db, 'lead.handoff', {
          lead_id: job.leadId,
          reason: `model unavailable: ${status}`,
        }, assistantCtx, deps.handlers);
        return { status: 'handed_off' };
      }
      throw error;
    }

    if (fatal !== null) {
      await recordError(fatal);
      throw fatal;
    }
    await recordOk(completion.totalUsage);

    // A successful opt-out ends the turn, but the turn's facts still compact: a later
    // inbound to an opted-out lead must not lose what this run learned.
    if (optedOut) {
      await compact();
      return { status: 'opted_out' };
    }

    // The reply lands through message.reply: internal stores sent, a channel transport queues.
    const reply = completion.text.trim();
    const replied = reply !== '' && !optOutPending;
    if (replied) {
      await executeCommand(deps.db, 'message.reply', {
        lead_id: job.leadId,
        body: reply,
        ...(newestInbound ? { reply_to_message_id: newestInbound.id } : {}),
      }, assistantCtx, deps.handlers);
    }

    // A handoff the model already executed still compacts: a later inbound must not lose
    // this turn's facts. The handoff came first, so a compaction throw cannot skip it.
    if (handedOff) {
      await compact();
      return { status: 'handed_off' };
    }

    // A booked visit ends the automated funnel: a human confirms the details. The handoff
    // runs before compaction so a compaction throw cannot skip it. Accepted limitation: the
    // memory write is best-effort, so a throw loses this turn's fragments. That is fine
    // because the lead left the assistant loop; revival or re-ingestion re-seeds the facts.
    if (booked) {
      await executeCommand(deps.db, 'lead.handoff', {
        lead_id: job.leadId,
        reason: 'appointment booked',
      }, assistantCtx, deps.handlers);
      // Only a reply stores the session this fragment lands in.
      if (replied) {
        await executeCommand(deps.db, 'conversation.remember', {
          lead_id: job.leadId,
          fragments: ['visita agendada'],
        }, assistantCtx, deps.handlers);
      }
      await compact();
      return { status: 'handed_off' };
    }

    // An empty reply also ends automated handling: the handoff runs before compaction so
    // a compaction throw cannot skip it.
    if (reply === '') {
      await executeCommand(deps.db, 'lead.handoff', {
        lead_id: job.leadId,
        reason: 'assistant produced no text',
      }, assistantCtx, deps.handlers);
      await compact();
      return { status: 'handed_off' };
    }

    // Every replied turn compacts, from the state the turn left behind.
    await compact();

    return { status: 'replied' };
  } finally {
    await executeCommand(
      deps.db,
      'lead.assistant_release',
      { lead_id: job.leadId, run_id: claim.run_id },
      systemCtx,
      deps.handlers,
    );
  }
}
