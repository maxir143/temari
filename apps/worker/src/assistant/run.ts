import {
  conversationTag,
  knowledgeSearch,
  leadDiscard,
  MediaLink,
  leadHandoff,
  leadOptOut,
  localeForCountry,
  messageSendEmail,
  propertyBrief,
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
  findNewestMessageWithMedia,
  loadAssistantContext,
  loadAssistantTurn,
  nextSendableAt,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import { propagateAttributes } from '@langfuse/tracing';
import { RetryableError } from '@temari/adapters';
import {
  generateText,
  hasToolCall,
  isStepCount,
  tool,
  type LanguageModel,
  type ModelMessage,
  type Tool,
} from 'ai';
import { z } from 'zod';
import { durableFacts } from './memory.ts';
import { buildHistoryMessages, loadRunConfig, recordTokenUsage, unavailableStatus } from './shared.ts';
import { type Slot } from './scheduling.ts';
import {
  bookedConfirmation,
  cancelledConfirmation,
  createVisitHelpers,
  findSlotsInput,
  rescheduledConfirmation,
} from './visits.ts';
import { unbackedClaims } from './claims.ts';
import { REPLY_PROMPT } from './prompts.ts';
import {
  listMessages,
  listMessagesInput,
  searchMessages,
  searchMessagesInput,
} from './thread.ts';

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
  hostTools?: (accountId: string) => Promise<{ tools: Record<string, Tool>; close(): Promise<void> }>;
};

export type AssistantRunJob = {
  accountId: string;
  leadId: string;
  purpose: 'first_contact' | 'reply' | 'follow_up' | 'rebook';
  afterMessageId?: string;
  visitStartsAt?: Date;
  /** The appointment a rebook run is about; carried onto its reply. */
  activityId?: string;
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

  let openedHostTools: { tools: Record<string, Tool>; close(): Promise<void> } | null = null;
  try {
    // First contact has no session yet: create and pin it so the pinned goal, not the
    // null-pin defaults, governs the first message. Idempotent when it already exists.
    if (job.purpose === 'first_contact') {
      await executeCommand(deps.db, 'conversation.ensure', { lead_id: job.leadId }, systemCtx, deps.handlers);
    }
    // The pinned knobs load once per run; the pace preset then sizes the context.
    const config = await loadRunConfig(deps.db, job.accountId, job.leadId);
    const pace = resolvePace(config.knobs);
    const turn = await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
      messageLimit: pace.context_messages,
    });
    const context = turn?.context;
    if (!context) {
      return { status: 'skipped', reason: 'lead not active' };
    }
    if (job.purpose === 'follow_up' && turn.newestMessageId !== job.afterMessageId) {
      return { status: 'skipped', reason: 'stale follow-up' };
    }
    if (context.lead.assistantState !== 'active' || context.lead.stage === 'trash' || context.lead.stage === 'discarded') {
      return { status: 'skipped', reason: 'lead not active' };
    }
    if (job.purpose === 'first_contact' && turn.newestInbound !== null) {
      return { status: 'skipped', reason: 'lead wrote first' };
    }

    // Dedupe and history share one snapshot, so the reply that marks the newest
    // inbound answered was built from a history that contains it. The dedupe read
    // itself stays unbounded by pace, which only trims `context.messages`.
    const { newestInbound, answered } = turn;
    const outbound = context.messages.filter((message) =>
      message.direction === 'outbound' && message.status !== 'failed' && !message.logged);

    // Render locale and the account's vocabulary, loaded once per run: every tool
    // result and memory fact carries the account's words.
    const me = await executeQuery(deps.db, 'account.me', {}, readCtx) as
      { account: { name: string; country: string; timezone: string } };
    const renderLocale = localeForCountry(me.account.country);
    const vocabulary = await executeQuery(deps.db, 'vocabulary.get', { locale: renderLocale }, readCtx) as
      { entries: VocabEntry[] };
    const timeZone = me.account.timezone;
    const replyChannel = (turn.newestInbound?.channel
      ?? context.conversations[0]?.channel
      ?? 'internal') as MessageChannel;
    const anchoredPropertyBrief = context.lead.anchorPropertyId === null
      ? null
      : await executeQuery(deps.db, 'property.brief', {
        property_id: context.lead.anchorPropertyId,
      }, readCtx).catch((error: unknown) => {
        if (error instanceof CommandError && error.code === 'not_found') return null;
        throw error;
      }) as object | null;

    const visits = createVisitHelpers({
      db: deps.db,
      accountId: job.accountId,
      leadId: job.leadId,
      readCtx,
      timeZone,
      locale: renderLocale,
      knobs: config.knobs,
    });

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
      // Retryable: a first reply that committed before compaction still gets its facts stored.
      await compact();
      // A retry after the reply committed but before its chain was scheduled recovers
      // the stored reply as the anchor; the schedule idempotency key dedupes the
      // original attempt.
      return {
        status: 'skipped',
        reason: 'already contacted',
        ...(turn.newestAssistantOutboundId === null
          ? {}
          : { messageId: turn.newestAssistantOutboundId }),
      };
    }
    if (job.purpose === 'reply' && newestInbound) {
      if (answered) {
        // Retryable: a reply that committed before the compaction step still gets its
        // facts stored on the next run, without sending a second reply.
        await compact();
        // Only an assistant answer anchors the chain; a human answer must stop it.
        return {
          status: 'skipped',
          reason: 'answered',
          ...(turn.assistantAnswerId === null ? {} : { messageId: turn.assistantAnswerId }),
        };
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
    const hostSession = optOutPending || !deps.hostTools
      ? null
      : await deps.hostTools(job.accountId);
    openedHostTools = hostSession;

    let handedOff = false;
    let optedOut = false;
    let booked = false;
    let rescheduled = false;
    let cancelled = false;
    let sent = false;
    const sharedLinks: MediaLink[] = [];
    let discardReason: string | null = null;
    let bookedSlot: Slot | null = null;
    let bookedPropertyName: string | null = null;
    let rescheduledSlot: Slot | null = null;
    let cancelledSlot: Slot | null = null;
    let fatal: unknown = null;

    /** Executes a deferred discard once; the flag clears so a second branch cannot repeat it. */
    async function discardPending(): Promise<void> {
      if (discardReason === null) return;
      const reason = discardReason;
      discardReason = null;
      // shortcut: a failed lead.discard after the stored reply is not retried (the retry sees the lead answered), add an outbox step if pilots show lost discards.
      await executeCommand(deps.db, 'lead.discard', {
        lead_id: job.leadId,
        reason,
      }, assistantCtx, deps.handlers);
    }

    async function runCommand(
      name: 'lead.qualify' | 'appointment.book' | 'appointment.update' | 'appointment.cancel' | 'lead.handoff' | 'lead.opt_out' | 'conversation.tag',
      input: unknown,
    ): Promise<CommandResult> {
      // A discard ends the turn; no later write in the same step may land on the old stage.
      if (discardReason !== null) return { ok: false, error: 'discarded' };
      try {
        return { ok: true, output: await executeCommand(deps.db, name, input, assistantCtx, deps.handlers) };
      } catch (error) {
        if (error instanceof CommandError) return { ok: false, error: error.code };
        throw error;
      }
    }

    async function runQuery(
      name: 'property.search' | 'property.brief' | 'vocabulary.search' | 'knowledge.search' | 'lead.get',
      input: unknown,
    ): Promise<CommandResult> {
      try {
        return { ok: true, output: await executeQuery(deps.db, name, input, readCtx) };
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
          'Devuelve horarios libres para ofrecer una visita, en el modo de ofertas configurado.',
        inputSchema: findSlotsInput,
        execute: guarded(async (input) => ({ ok: true, ...await visits.findSlots(input) })),
      }),
      property_search: tool({
        description:
          'Busca inmuebles disponibles del corredor. Pon en locations la zona, ciudad o colonia que mencionó el lead, una por elemento, con las palabras del lead. Los resultados traen etiquetas (labels), el lugar (estado, ciudad, colonia) que puedes compartir aunque la dirección sea privada, y locations con lo que se resolvió.',
        inputSchema: propertySearch.input,
        execute: guarded(async (input) => {
          // Core builds the labels; the worker forwards the output unchanged.
          const result = await runQuery('property.search', input);
          if (!result.ok) return result;
          return { ok: true, ...result.output as { items: unknown[]; locations?: unknown[] } };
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
          'Mapea una palabra del lead a la clave del vocabulario (por ejemplo "recámaras" a spec.bedrooms).',
        inputSchema: vocabularySearch.input.omit({ locale: true }),
        execute: guarded(async ({ text, domain }) => {
          const result = await runQuery('vocabulary.search', { text, domain, locale: renderLocale });
          if (!result.ok) return result;
          return { ok: true, ...result.output as { locale: string; matches: Array<{ key: string; label: string }> } };
        }),
      }),
      knowledge_search: tool({
        description:
          'Busca en las notas del corredor (zonas, proceso de compra, créditos, mantenimiento, preguntas frecuentes). Úsala antes de decir que no sabes algo del corredor. Usa topic "complaint" para quejas sobre el servicio y "legal" para contratos, derechos y procesos legales.',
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
        description:
          'Reserva la visita a la hora que pide el lead; el código la ajusta a un hueco libre real. Si la visita es por un inmueble que mostraste, pasa su property_id; omitirlo usa la propiedad anclada del lead.',
        inputSchema: z.object({
          requested_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
          property_id: z.uuid().optional(),
        }),
        execute: guarded(async ({ requested_at, property_id }) => {
          let propertyName: string | null = null;
          if (property_id !== undefined) {
            const property = await runQuery('property.brief', { property_id });
            if (!property.ok) return { ok: false, error: 'unknown_property' };
            propertyName = (property.output as { name: string }).name;
          }
          const snapped = await visits.snapVisit(requested_at, 60);
          if (!snapped.ok) return snapped;
          const result = await runCommand('appointment.book', {
            lead_id: job.leadId,
            starts_at: snapped.startsAt.toISOString(),
            duration_minutes: 60,
            ...(property_id === undefined ? {} : { property_id }),
          });
          if (result.ok) {
            booked = true;
            bookedSlot = { startsAt: snapped.startsAt, endsAt: snapped.endsAt };
            bookedPropertyName = property_id === undefined
              ? (anchoredPropertyBrief as { name?: string } | null)?.name ?? null
              : propertyName;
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
          const snapped = await visits.snapVisit(requested_at, durationMinutes, activity_id);
          if (!snapped.ok) return snapped;
          const result = await runCommand('appointment.update', {
            activity_id,
            starts_at: snapped.startsAt.toISOString(),
          });
          if (result.ok) {
            rescheduled = true;
            const output = result.output as { starts_at: string; ends_at: string };
            rescheduledSlot = {
              startsAt: new Date(output.starts_at),
              endsAt: new Date(output.ends_at),
            };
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
          const result = await runCommand('appointment.cancel', { activity_id });
          if (result.ok) {
            cancelled = true;
            cancelledSlot = visit;
          }
          return result;
        }),
      }),
      tag_conversation: tool({
        description: 'Marca la conversación del lead como una queja del servicio o un asunto legal para que una persona lo vea.',
        inputSchema: conversationTag.input.omit({ lead_id: true }),
        execute: guarded(async ({ tag }) => {
          const result = await runCommand('conversation.tag', { lead_id: job.leadId, tag });
          if (!result.ok) return result;
          return { ok: true, ...result.output as { tags: unknown[] } };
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
      discard: tool({
        description:
          'Descarta al lead cuando el inmueble no es para él y ya no está comprando ni rentando; indica el motivo.',
        inputSchema: leadDiscard.input.omit({ lead_id: true }),
        execute: guarded(async ({ reason }) => {
          // Deferred until the closing reply is stored: a discarded lead refuses
          // automated sends, and this run's reply is the polite close.
          discardReason = reason;
          return { ok: true, output: { lead_id: job.leadId } };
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
      send_email: tool({
        description:
          'Envía un correo electrónico al lead a su dirección conocida y devuelve ok, no_email o withheld.',
        inputSchema: messageSendEmail.input.omit({ lead_id: true }),
        execute: guarded(async ({ subject, body }) => {
          try {
            const result = await executeCommand(deps.db, 'message.send_email', {
              lead_id: job.leadId, subject, body,
            }, assistantCtx, deps.handlers) as { withheld?: true };
            if (result.withheld) return { ok: false, reason: 'withheld' };
            sent = true;
            return { ok: true };
          } catch (error) {
            if (
              error instanceof CommandError
              && error.code === 'invalid_input'
              && error.message === 'no_email'
            ) {
              return { ok: false, reason: 'no_email' };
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
          url: MediaLink.shape.url,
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
      list_messages: tool({
        description:
          'Lista los mensajes más recientes de esta conversación, del más nuevo al más viejo.',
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
          'Busca un término en el texto de los mensajes de esta conversación.',
        inputSchema: searchMessagesInput,
        execute: guarded(async (input) =>
          searchMessages({
            db: deps.db, ctx: readCtx, leadId: job.leadId,
            since: config.contextFrom?.toISOString() ?? null,
            locale: renderLocale, timeZone,
          }, input)),
      }),
    };
    // Code guard, not only a prompt rule: a non-booking goal cannot call the booking
    // tools, so the funnel's end state is real even if the model tries.
    const {
      find_slots: _slots,
      book_appointment: _book,
      reschedule_appointment: _reschedule,
      cancel_appointment: _cancel,
      ...nonBookingTools
    } = allTools;
    const goalTools = config.knobs.goal === 'book_visit' ? allTools : nonBookingTools;
    // A listing-scoped conversation cannot offer inventory it cannot search.
    const { property_search: _search, ...listingScopeTools } = goalTools;
    const scopedTools = config.knobs.offer_scope === 'listing' ? listingScopeTools : goalTools;
    const tools = optOutPending
      ? { opt_out: allTools.opt_out, handoff: allTools.handoff }
      : { ...(hostSession?.tools ?? {}), ...scopedTools };

    // The cutover is a view for the model only: dedupe and the reply budget above read
    // the full stored thread, never contextFrom.
    const history = buildHistoryMessages(context, config.contextFrom, renderLocale, timeZone);
    const agentName = context.lead.agentName ?? config.knobs.agent_name ?? null;
    const presentationTemplate = config.knobs.presentation
      ?? (agentName === null
        ? 'asistente virtual de {{account.name}}'
        : '{{agent.name}}, asistente virtual de {{account.name}}');
    const presentation = renderTemplate(presentationTemplate, {
      ...(agentName === null ? {} : { 'agent.name': agentName }),
      'account.name': me.account.name,
    });
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: REPLY_PROMPT.leadData({
          now: new Date(),
          accountName: me.account.name,
          leadName: context.lead.name,
          presentation,
          agentName,
          qualification: context.lead.qualification,
          memory: context.memory,
          locale: deps.locale ?? renderLocale,
          timeZone: me.account.timezone,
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
        }),
      },
      ...history,
    ];

    const recordTokens = (usage: { inputTokens?: number; outputTokens?: number }) =>
      recordTokenUsage(deps.db, systemCtx, deps.handlers, usage);

    let completion;
    try {
      completion = await propagateAttributes({
        traceName: `assistant.${job.purpose}`,
        userId: job.accountId,
        sessionId: job.leadId,
        tags: [job.purpose],
        metadata: { prompt_version: REPLY_PROMPT.version },
      }, () => generateText({
        model: deps.model,
        system: REPLY_PROMPT.system({
          now: new Date(),
          accountName: me.account.name,
          leadName: context.lead.name,
          presentation,
          agentName,
          qualification: context.lead.qualification,
          memory: context.memory,
          locale: deps.locale ?? renderLocale,
          timeZone: me.account.timezone,
          channel: replyChannel,
          optOutPending,
          knobs: config.knobs,
          purpose: job.purpose,
          visitStartsAt: job.visitStartsAt,
          hostContext: context.lead.context,
          propertyBrief: anchoredPropertyBrief,
          greeted: context.greeted,
          startedBy: context.startedBy,
        }),
        messages,
        tools,
        abortSignal: AbortSignal.timeout(60_000),
        // The outbox owns retries; an SDK retry loop would outlive the lease.
        maxRetries: 0,
        onStepFinish: async ({ usage }) => {
          await recordTokens(usage);
        },
        stopWhen: [
          hasToolCall('handoff'),
          hasToolCall('opt_out'),
          hasToolCall('discard'),
          isStepCount(pace.max_steps),
        ],
      }));
    } catch (error) {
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

    if (fatal !== null) throw fatal;

    // A successful opt-out ends the turn, but the turn's facts still compact: a later
    // inbound to an opted-out lead must not lose what this run learned.
    if (optedOut) {
      await compact();
      return { status: 'opted_out' };
    }

    // An unbacked claim never reaches the lead: the reply is dropped and a human takes over,
    // because a lead told "agendé tu visita" without a booking waits for nothing.
    const modelReply = completion.text.trim();
    // Accepted media links ride on this reply; the "sent" claim is checked before storage, but text and links are one message, so a withheld reply shows the lead neither.
    const unbacked = optOutPending
      ? []
      : unbackedClaims(modelReply, {
          booked,
          handedOff,
          optedOut,
          sent: sent || sharedLinks.length > 0,
          rescheduled,
          cancelled,
        });
    if (unbacked.length > 0) {
      // A pending discard is the model's own decision and lands before the handoff.
      await discardPending();
      if (!handedOff) {
        await executeCommand(deps.db, 'lead.handoff', {
          lead_id: job.leadId,
          reason: `unbacked claim: ${unbacked.join(', ')}`,
        }, assistantCtx, deps.handlers);
      }
      await compact();
      return { status: 'handed_off' };
    }

    // Confirmations of real actions are written by code from the tool result, never by the model.
    const confirmations = [
      booked && bookedSlot
        ? bookedConfirmation(bookedSlot, bookedPropertyName, renderLocale, timeZone)
        : null,
      rescheduled && rescheduledSlot
        ? rescheduledConfirmation(rescheduledSlot, renderLocale, timeZone)
        : null,
      cancelled && cancelledSlot
        ? cancelledConfirmation(cancelledSlot, renderLocale, timeZone)
        : null,
      handedOff ? 'Un agente te escribirá por aquí.' : null,
    ].filter((line): line is string => line !== null);
    // The reply lands through message.reply: every channel queues, then the host or transport delivers.
    const reply = [modelReply, ...confirmations].filter(function (line) { return line !== ''; }).join('\n\n');
    const hasSharedLinks = sharedLinks.length > 0;
    const replied = (reply !== '' || hasSharedLinks) && !optOutPending;
    let messageId: string | undefined;
    if (replied) {
      try {
        // Revalidate the anchor at the send boundary: the lease fences runs, not inbound
        // commits, so a lead reply during generation must not get a proactive nudge on top.
        // shortcut: a commit racing the same read can still slip through, an in-command check needs an anchor field on the message.reply contract.
        if (job.purpose === 'follow_up') {
          const fresh = await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
            messageLimit: pace.context_messages,
          });
          if (!fresh || fresh.newestMessageId !== job.afterMessageId) {
            await compact();
            return { status: 'skipped', reason: 'stale follow-up' };
          }
        }
        // A proactive send that crosses 21:00 during generation is retried, and the due
        // event defers it to the next 09:00; inbound replies are exempt. A booked visit or
        // an executed handoff sends its confirmation like a reply.
        // shortcut: the external transport delivers its queued sends without this check, add it when a real sender lands.
        if (
          job.purpose !== 'reply'
          && !booked
          && !rescheduled
          && !cancelled
          && !handedOff
          && nextSendableAt(new Date(), timeZone, resolveQuietHours(config.knobs)).getTime() > Date.now()
        ) {
          throw new RetryableError('assistant quiet hours');
        }
        const stored = await executeCommand(deps.db, 'message.reply', {
          lead_id: job.leadId,
          ...(reply === '' ? {} : { body: reply }),
          ...(hasSharedLinks ? { attachments: sharedLinks } : {}),
          ...(newestInbound ? { reply_to_message_id: newestInbound.id } : {}),
        }, {
          ...assistantCtx,
          automation: {
            category: job.purpose,
            ...(job.activityId === undefined ? {} : { activityId: job.activityId }),
          },
        }, deps.handlers) as { message_id?: string; withheld?: true };
        if (stored.withheld) {
          await discardPending();
          return { status: 'skipped', reason: 'window closed' };
        }
        messageId = stored.message_id;
      } catch (error) {
        // The model chose to discard even though the reply failed: execute it before retrying.
        await discardPending();
        throw error;
      }
    }

    if (discardReason !== null) {
      await discardPending();
      await compact();
      return { status: 'replied' };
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

    // An empty reply without shared media also ends automated handling: the handoff
    // runs before compaction so a compaction throw cannot skip it.
    if (reply === '' && !hasSharedLinks) {
      await executeCommand(deps.db, 'lead.handoff', {
        lead_id: job.leadId,
        reason: 'assistant produced no text',
      }, assistantCtx, deps.handlers);
      await compact();
      return { status: 'handed_off' };
    }

    // The reply that reaches the 24h budget hands off in the same run, so the lead
    // hears a human is taking over right after the last allowed reply.
    if (replied) {
      const repliesAfter = await countRecentAssistantReplies(
        deps.db, job.accountId, job.leadId, new Date(Date.now() - 24 * 3600_000),
      );
      if (repliesAfter >= pace.replies_24h) {
        await executeCommand(deps.db, 'lead.handoff', {
          lead_id: job.leadId,
          reason: 'turn budget',
        }, assistantCtx, deps.handlers);
        await compact();
        return { status: 'handed_off' };
      }
    }

    // Every replied turn compacts, from the state the turn left behind.
    await compact();

    return { status: 'replied', ...(messageId === undefined ? {} : { messageId }) };
  } finally {
    try {
      if (openedHostTools) await openedHostTools.close();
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
}
