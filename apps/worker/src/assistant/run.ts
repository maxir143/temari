import {
  appointmentBook,
  leadHandoff,
  leadOptOut,
  localeForCountry,
  propertyGet,
  propertySearch,
  qualificationFields,
  vocabularySearch,
  type CommandName,
  type ModelSlot,
  type SecretProvider,
} from '@temari/contracts';
import {
  CommandError,
  countRecentAssistantReplies,
  executeCommand,
  executeQuery,
  findOpenSlots,
  loadAssistantContext,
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
import { REPLY_PROMPT } from './prompts.ts';
import { listMessages, listMessagesInput, searchMessages, searchMessagesInput } from './thread.ts';

type PropertyCard = z.infer<typeof propertySearch.output>['items'][number];
type PropertyGetOutput = z.infer<typeof propertyGet.output>;
type VocabEntry = { key: string; label: string };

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
    const context = await loadAssistantContext(deps.db, job.accountId, job.leadId);
    if (!context || context.lead.assistantState !== 'active' || context.lead.stage === 'trash') {
      return { status: 'skipped', reason: 'lead not active' };
    }

    const newestInbound = [...context.messages]
      .reverse()
      .find((message) => message.direction === 'inbound') ?? null;
    const outbound = context.messages.filter((message) =>
      message.direction === 'outbound' && message.status !== 'failed');

    // Render locale and the account's vocabulary, loaded once per run: every tool
    // result and memory fact carries the account's words.
    const me = await executeQuery(deps.db, 'account.me', {}, readCtx) as
      { account: { country: string } };
    const renderLocale = localeForCountry(me.account.country);
    const vocabulary = await executeQuery(deps.db, 'vocabulary.get', { locale: renderLocale }, readCtx) as
      { entries: VocabEntry[] };
    const labels = new Map(vocabulary.entries.map((entry) => [entry.key, entry.label]));
    const label = (key: string): string | undefined => labels.get(key);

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
      const answered = outbound.some((message) =>
        message.meta.reply_to_message_id === newestInbound.id
        || ((message.sentBy?.type === 'user' || message.sentBy?.type === 'api_key')
          && message.createdAt > newestInbound.createdAt));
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
    if (recentAssistantReplies >= 8) {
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
      operations: ReadonlyArray<{ type: string; rental_period: string | null }>;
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
          type_label: label(`operation.${operation.type}`),
          rental_period_label: operation.rental_period
            ? label(`rental_period.${operation.rental_period}`)
            : undefined,
        })),
      };
    }

    /** Full property detail for the model; the private address never leaves this
      * function unless the property reveals it (docs/domains/assistant.md). */
    function propertyForModel(found: PropertyGetOutput) {
      return {
        id: found.id,
        name: found.name,
        kind_label: label(`kind.${found.kind}`),
        subtype_label: found.subtype ? label(`subtype.${found.kind}.${found.subtype}`) : undefined,
        use_label: found.use ? label(`use.${found.use}`) : undefined,
        description: found.description,
        location: {
          latitude: found.location.latitude,
          longitude: found.location.longitude,
          precision: found.location.precision,
          precision_label: found.location.precision
            ? label(`location_precision.${found.location.precision}`)
            : undefined,
          address_public: found.location.address_public,
          // Code guard: the private address only travels when the property reveals it.
          ...(found.location.reveal_private_address
            ? { address_private: found.location.address_private }
            : {}),
        },
        placement: found.placement,
        delivery: found.delivery === null ? null : {
          stage: found.delivery.stage,
          delivery_stage_label: label(`delivery_stage.${found.delivery.stage}`),
          date: found.delivery.date,
          date_precision: found.delivery.date_precision,
          finish: found.delivery.finish,
          finish_label: found.delivery.finish ? label(`finish.${found.delivery.finish}`) : undefined,
        },
        financials: {
          operations: found.financials.operations.map((operation) => ({
            type: operation.type,
            type_label: label(`operation.${operation.type}`),
            price: operation.price,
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
        description: 'Devuelve horarios libres del agente para ofrecer una visita.',
        inputSchema: z.object({ days: z.int().min(1).max(14).optional() }),
        execute: guarded(async ({ days }) => {
          const slots = await findOpenSlots(deps.db, job.accountId, {
            from: new Date(Date.now() + 2 * 3600_000),
            days: days ?? 7,
            durationMinutes: 60,
          });
          return {
            ok: true,
            slots: slots.map((slot) => ({
              user_id: slot.userId,
              starts_at: slot.startsAt.toISOString(),
              ends_at: slot.endsAt.toISOString(),
            })),
          };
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
          // The lead-facing assistant reads available inventory only, like property.search.
          if (found.status !== 'available') return { ok: false, error: 'not_found' };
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
      book_appointment: tool({
        description: 'Reserva la visita en el horario elegido por el lead.',
        inputSchema: appointmentBook.input.pick({ user_id: true, starts_at: true }),
        execute: guarded(async ({ user_id, starts_at }) => {
          const result = await runCommand('appointment.book', {
            lead_id: job.leadId,
            user_id,
            starts_at,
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
          listMessages({ db: deps.db, ctx: readCtx, leadId: job.leadId }, input)),
      }),
      search_messages: tool({
        description:
          'Busca un término en el texto de los mensajes de esta conversación.',
        inputSchema: searchMessagesInput,
        execute: guarded(async (input) =>
          searchMessages({ db: deps.db, ctx: readCtx, leadId: job.leadId }, input)),
      }),
    };
    const tools = optOutPending
      ? { opt_out: allTools.opt_out, handoff: allTools.handoff }
      : allTools;

    const history: ModelMessage[] = context.messages.length === 0
      ? [{ role: 'user', content: '(nuevo lead, primer contacto)' }]
      : context.messages
        .filter((message) => message.direction === 'inbound' || message.status !== 'failed')
        .map((message) => ({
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
          locale: deps.locale ?? 'es-MX',
          optOutPending,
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
          locale: deps.locale ?? 'es-MX',
          optOutPending,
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
          isStepCount(6),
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
