import {
  conversationTag,
  leadOptOut,
  localeForCountry,
  qualificationFields,
  resolvePace,
  type CommandName,
  type ModelSlot,
  type SecretProvider,
} from '@temari/contracts';
import {
  CommandError,
  countRecentInboundMessages,
  executeCommand,
  executeQuery,
  hasIdempotencyKey,
  loadAssistantTurn,
  loadLeadCalendar,
  loadLeadInventoryScope,
  lockListeningLead,
  withListeningLead,
  withScheduledAppointment,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import { propagateAttributes } from '@langfuse/tracing';
import { generateText, hasToolCall, isStepCount, tool, type LanguageModel } from 'ai';
import { z } from 'zod';
import { LISTEN_PROMPT } from './prompts.ts';
import { traceRun } from './trace.ts';
import { leadCard } from './lead-card.ts';
import { readLeadMedia, type LeadMediaDeps } from './lead-media.ts';
import { leadLanguageOf } from './language.ts';
import { formatSlot, type Slot } from './scheduling.ts';
import {
  buildHistoryMessages, historyHasDeleted, historyHasMarks, liveMessages, loadRunConfig, recordTokenUsage, unavailableStatus,
} from './shared.ts';
import {
  createVisitHelpers,
  findSlotsInput,
  rescheduledConfirmation,
  cancelledConfirmation,
  textLocale,
} from './visits.ts';
import {
  listMessages,
  listMessagesInput,
  searchMessages,
  searchMessagesInput,
} from './thread.ts';

type CommandResult =
  | { ok: true; output: unknown }
  | { ok: false; error: string };

type AppointmentTx = Parameters<Parameters<typeof withScheduledAppointment>[4]>[0];

type ListeningRunDeps = {
  db: Db;
  model: LanguageModel;
  modelId: string;
  slot?: ModelSlot;
  provider?: SecretProvider;
  locale?: 'es-MX' | 'es-ES';
  handlers?: Partial<Record<CommandName, Handler>>;
  /** Reads the lead's inbound photos and voice notes before the listening prompt; absent = no reads. */
  media?: LeadMediaDeps;
};

type ListeningRunJob = {
  accountId: string;
  leadId: string;
  /** The inbound message that triggered this listening run. */
  messageId: string;
  /** An edit of the message: the version the event named and the text it replaced. */
  edit?: { version: number; oldText: string };
  correlationId: string;
};

type ListeningRunResult = {
  status: 'listened' | 'opted_out' | 'skipped' | 'busy';
  reason?: string;
};

function slotLabel(startsAt: Date, locale: string, timeZone: string): string {
  const slot: Slot = { startsAt, endsAt: startsAt };
  return formatSlot(slot, locale, timeZone);
}

function toldSentence(told: boolean): string {
  return told ? 'Se avisó al lead.' : 'No se avisó al lead.';
}

function rescheduleNote(input: {
  oldStartsAt: Date;
  newSlot: Slot;
  propertyName: string | null;
  told: boolean;
  locale: string;
  timeZone: string;
}): string {
  const oldLabel = slotLabel(input.oldStartsAt, input.locale, input.timeZone);
  const newLabel = formatSlot(input.newSlot, input.locale, input.timeZone);
  const property = input.propertyName === null ? '' : `, ${input.propertyName}`;
  return `Visita reagendada: ${oldLabel} → ${newLabel}${property}. ${toldSentence(input.told)}`
    .slice(0, 1000);
}

function cancelNote(input: {
  oldStartsAt: Date;
  propertyName: string | null;
  told: boolean;
  locale: string;
  timeZone: string;
}): string {
  const oldLabel = slotLabel(input.oldStartsAt, input.locale, input.timeZone);
  const property = input.propertyName === null ? '' : `, ${input.propertyName}`;
  return `Visita cancelada: ${oldLabel}${property}. ${toldSentence(input.told)}`
    .slice(0, 1000);
}

function sensitiveTagNote(tags: Set<string>): string {
  const complaint = tags.has('complaint');
  const legal = tags.has('legal');
  if (complaint && legal) return 'El lead tiene una queja del servicio y un asunto legal; revisa la conversación.';
  if (legal) return 'El lead planteó un asunto legal; revisa la conversación.';
  return 'El lead tiene una queja del servicio; revisa la conversación.';
}

/**
 * The listening run after a handoff: reads each lead message, may move or
 * cancel a visit and alert the human, and never writes its own words to the lead.
 */
export function runListening(
  deps: ListeningRunDeps,
  job: ListeningRunJob,
): Promise<ListeningRunResult> {
  return traceRun('assistant.listen', {
    traceName: 'assistant.listen',
    userId: job.accountId,
    sessionId: job.leadId,
    tags: ['listen'],
    metadata: { prompt_version: LISTEN_PROMPT.version, purpose: 'listen' },
  }, () => runListeningTurn(deps, job));
}

async function runListeningTurn(
  deps: ListeningRunDeps,
  job: ListeningRunJob,
): Promise<ListeningRunResult> {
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
  if (!claim.run_id) return { status: 'busy' };

  try {
    // Re-check state, listening flag and the newest inbound under the lease.
    const config = await loadRunConfig(deps.db, job.accountId, job.leadId);
    const pace = resolvePace(config.knobs);
    const turn = await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
      messageLimit: pace.context_messages,
    });
    const context = turn?.context;
    if (!context) return { status: 'skipped', reason: 'lead not found' };
    if (context.lead.assistantState !== 'handoff') {
      return { status: 'skipped', reason: 'not in handoff' };
    }
    if (context.lead.stage === 'trash' || context.lead.stage === 'discarded') {
      return { status: 'skipped', reason: 'lead not active' };
    }
    if (!context.conversations.some((conversation) => conversation.listening)) {
      return { status: 'skipped', reason: 'not listening' };
    }
    // The lead deleted the message this run is for after the event: nothing to act on.
    if (context.messages.some((message) => message.id === job.messageId && message.deletedAt)) {
      return { status: 'skipped', reason: 'deleted' };
    }
    if (job.edit === undefined) {
      if (!turn.newestInbound || turn.newestInbound.id !== job.messageId) {
        return { status: 'skipped', reason: 'not newest inbound' };
      }
    } else {
      // An edit may be of an older message: it must still be in the window, at the version the event named.
      const edited = context.messages.find((message) => message.id === job.messageId);
      if (edited === undefined || edited.version !== job.edit.version) {
        return { status: 'skipped', reason: 'stale edit' };
      }
    }
    // The lead's inventory scope loads once per run; every read and command of the run carries it.
    const inventoryScope = await loadLeadInventoryScope(deps.db, job.accountId, job.leadId);
    const assistantCtx: CommandContext = {
      accountId: job.accountId,
      actor: { type: 'assistant', id: 'assistant' },
      scopes: ['leads:write'],
      correlationId: job.correlationId,
      inventoryScope,
    };
    const readCtx: CommandContext = {
      accountId: job.accountId,
      actor: { type: 'assistant', id: 'assistant' },
      scopes: ['leads:read', 'properties:read'],
      correlationId: job.correlationId,
      inventoryScope,
    };
    // An edit gets its own keys per version, so a second edit can still act.
    const messageToken = job.edit === undefined ? job.messageId : `${job.messageId}:v${job.edit.version}`;
    const messageKey = (suffix: string) => `listen:${messageToken}:${suffix}`;
    const changeKey = messageKey('change');
    const alertKey = messageKey('alert');
    if (await hasIdempotencyKey(deps.db, job.accountId, changeKey)) {
      return { status: 'skipped', reason: 'already changed' };
    }

    const since = new Date(Date.now() - 24 * 3600_000);
    const inboundCount = await countRecentInboundMessages(
      deps.db, job.accountId, job.leadId, since,
    );
    if (inboundCount > pace.replies_24h) {
      console.log(JSON.stringify({
        event: 'assistant_listen_budget',
        lead_id: job.leadId,
        count: inboundCount,
        limit: pace.replies_24h,
      }));
      const utcDay = new Date().toISOString().slice(0, 10);
      let budgetDenied = false;
      await withListeningLead(deps.db, job.accountId, job.leadId, async (tx, listening) => {
        if (!listening) {
          budgetDenied = true;
          return;
        }
        try {
          await executeCommand(tx, 'lead.handoff', {
            lead_id: job.leadId,
            reason: 'listening',
            note: 'Hay muchos mensajes hoy: dejé de revisar este chat.',
          }, {
            ...assistantCtx,
            idempotencyKey: `listen:budget:${job.leadId}:${utcDay}`,
          }, deps.handlers);
        } catch (error) {
          if (!(error instanceof CommandError)) throw error;
        }
      });
      if (budgetDenied) return { status: 'skipped', reason: 'not listening' };
      return { status: 'skipped', reason: 'budget' };
    }

    const me = await executeQuery(deps.db, 'account.me', {}, readCtx) as
      { account: { name: string; country: string; timezone: string } };
    // The agent's country replaces the account's for this run; null keeps the account's.
    const country = config.knobs.country ?? me.account.country;
    const renderLocale = localeForCountry(country);
    const runReadCtx: CommandContext & { country: string } = { ...readCtx, country };
    const locale = deps.locale ?? renderLocale;
    // The agent's calendar sets slots and capacity; the hours the lead reads and gets use the response timezone.
    const calendar = await loadLeadCalendar(deps.db, job.accountId, job.leadId);
    // Inbound photos and voice notes the worker can open are read before the prompt; no slot, no read.
    const media = deps.media === undefined
      ? { messages: context.messages, unopened: false }
      : await readLeadMedia(deps.media, {
        db: deps.db,
        accountId: job.accountId,
        ctx: assistantCtx,
        handlers: deps.handlers,
        messages: context.messages,
        language: leadLanguageOf(liveMessages(context.messages), context.lead.language, config.knobs.language),
        reload: async () => (await loadAssistantTurn(deps.db, job.accountId, job.leadId, {
          messageLimit: pace.context_messages,
        }))?.context.messages ?? [],
        recordTokens: (usage) => recordTokenUsage(deps.db, systemCtx, deps.handlers, usage),
      });
    const mediaContext = { ...context, messages: [...media.messages] };
    const timeZone = context.responseTimezone;
    const vocabulary = await executeQuery(deps.db, 'vocabulary.get', { locale: renderLocale }, readCtx) as
      { entries: Array<{ key: string; label: string }> };
    const language = leadLanguageOf(liveMessages(mediaContext.messages), context.lead.language, config.knobs.language);
    const anchoredPropertyBrief = context.lead.anchorPropertyId === null
      ? null
      : await executeQuery(deps.db, 'property.brief', {
        property_id: context.lead.anchorPropertyId,
      }, runReadCtx).catch((error: unknown) => {
        if (error instanceof CommandError && error.code === 'not_found') return null;
        throw error;
      }) as object | null;
    const visits = createVisitHelpers({
      db: deps.db,
      accountId: job.accountId,
      leadId: job.leadId,
      readCtx,
      calendarId: calendar.id,
      timeZone,
      locale: textLocale(language, renderLocale),
      knobs: config.knobs,
    });

    const optOutPending = context.conversations.some((conversation) =>
      conversation.optOutRequestedAt !== null);
    const initialTags = new Set(context.conversations.flatMap((conversation) => conversation.tags));
    const sensitiveTags = new Set<string>();
    let changed = false;
    let alerted = await hasIdempotencyKey(deps.db, job.accountId, alertKey);
    let optedOut = false;
    let notListening = false;
    let fatal: unknown = null;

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

    async function runCommandInTx(
      tx: AppointmentTx,
      name: 'lead.qualify' | 'conversation.tag' | 'lead.opt_out' | 'lead.handoff',
      input: unknown,
      idempotencyKey: string,
    ): Promise<CommandResult> {
      try {
        return {
          ok: true,
          output: await executeCommand(tx, name, input, {
            ...assistantCtx,
            idempotencyKey,
          }, deps.handlers),
        };
      } catch (error) {
        if (error instanceof CommandError) return { ok: false, error: error.code };
        throw error;
      }
    }

    async function runListeningCommand(
      name: 'lead.qualify' | 'conversation.tag' | 'lead.handoff',
      input: unknown,
      idempotencyKey: string,
    ): Promise<CommandResult> {
      if (notListening) return { ok: false, error: 'not_listening' };
      let denied = false;
      const result = await withListeningLead(
        deps.db, job.accountId, job.leadId,
        async (tx, listening) => {
          if (!listening) {
            denied = true;
            return { ok: false, error: 'not_listening' } as CommandResult;
          }
          return runCommandInTx(tx, name, input, idempotencyKey);
        },
      );
      if (denied) notListening = true;
      return result;
    }

    function qualifyKey(fields: Record<string, unknown>): string {
      const entries = Object.entries(fields)
        .filter(([, value]) => value !== undefined)
        .sort(([left], [right]) => left.localeCompare(right));
      return messageKey(`qualify:${JSON.stringify(entries)}`);
    }

    async function sendFixedText(tx: AppointmentTx, body: string): Promise<boolean> {
      try {
        const stored = await executeCommand(tx, 'message.reply', {
          lead_id: job.leadId,
          body,
          reply_to_message_id: job.messageId,
        }, {
          ...assistantCtx,
          idempotencyKey: messageKey('text'),
          automation: { category: 'reply' },
        }, deps.handlers) as { withheld?: true };
        return stored.withheld !== true;
      } catch (error) {
        // A refused text never undoes the move; the alert says the lead was not told.
        if (error instanceof CommandError) return false;
        throw error;
      }
    }

    async function sendAlertInTx(tx: AppointmentTx, note: string): Promise<void> {
      if (alerted) return;
      await executeCommand(tx, 'lead.handoff', {
        lead_id: job.leadId,
        reason: 'listening',
        note,
      }, {
        ...assistantCtx,
        idempotencyKey: alertKey,
      }, deps.handlers);
      alerted = true;
    }

    async function sendAlertOutside(note: string): Promise<void> {
      if (alerted) return;
      const result = await runListeningCommand('lead.handoff', {
        lead_id: job.leadId,
        reason: 'listening',
        note,
      }, alertKey);
      if (result.ok) alerted = true;
    }

    async function alertSensitiveTags(): Promise<void> {
      if (sensitiveTags.size === 0 || alerted) return;
      try {
        await sendAlertOutside(sensitiveTagNote(sensitiveTags));
      } catch {
        // Keep the original failure; the alert key makes a retry skip the alert.
      }
    }

    const tools = {
      find_slots: tool({
        description:
          'Devuelve horarios libres para ofrecer o comprobar una visita, en el modo de ofertas configurado.',
        inputSchema: findSlotsInput,
        execute: guarded(async (input) => ({ ok: true, ...await visits.findSlots(input) })),
      }),
      reschedule_appointment: tool({
        description:
          'Cambia una visita próxima del lead a otro horario; el código lo ajusta a un hueco libre real.',
        inputSchema: z.object({
          activity_id: z.uuid(),
          requested_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
        }),
        execute: guarded(async ({ activity_id, requested_at }) => {
          if (notListening) return { ok: false, error: 'not_listening' };
          if (alerted) return { ok: false, error: 'already_alerted' };
          if (changed) return { ok: false, error: 'change_limit' };
          const visit = await visits.ownUpcomingVisit(activity_id);
          if (!visit) return { ok: false, error: 'unknown_appointment' };
          const durationMinutes = Math.round(
            (visit.endsAt.getTime() - visit.startsAt.getTime()) / 60_000,
          );
          // The move reads its times on the calendar the visit is booked on, not the agent's.
          const snapped = await visits.snapVisit(requested_at, durationMinutes, activity_id, visit);
          if (!snapped.ok) return snapped;
          let outcome: CommandResult | null = null;
          let ran = false;
          let denied = false;
          try {
            await withScheduledAppointment(
              deps.db, job.accountId, job.leadId, activity_id,
              async (tx, lockedStartsAt) => {
                if (!(await lockListeningLead(tx, job.accountId, job.leadId))) {
                  denied = true;
                  return;
                }
                ran = true;
                const updated = await executeCommand(tx, 'appointment.update', {
                  activity_id,
                  starts_at: snapped.startsAt.toISOString(),
                }, {
                  ...assistantCtx,
                  idempotencyKey: changeKey,
                }, deps.handlers) as { starts_at: string; ends_at: string };
                const newSlot: Slot = {
                  startsAt: new Date(updated.starts_at),
                  endsAt: new Date(updated.ends_at),
                };
                const told = await sendFixedText(
                  tx, rescheduledConfirmation(newSlot, locale, timeZone, language, visit.online, timeZone !== visit.timeZone),
                );
                await sendAlertInTx(tx, rescheduleNote({
                  oldStartsAt: lockedStartsAt,
                  newSlot,
                  propertyName: visit.propertyName,
                  told,
                  locale,
                  timeZone,
                }));
                outcome = { ok: true, output: updated };
              },
            );
          } catch (error) {
            if (error instanceof CommandError) return { ok: false, error: error.code };
            throw error;
          }
          if (denied) {
            notListening = true;
            return { ok: false, error: 'not_listening' };
          }
          if (!ran || outcome === null) return { ok: false, error: 'unknown_appointment' };
          changed = true;
          return outcome;
        }),
      }),
      cancel_appointment: tool({
        description: 'Cancela una visita próxima del lead.',
        inputSchema: z.object({ activity_id: z.uuid() }),
        execute: guarded(async ({ activity_id }) => {
          if (notListening) return { ok: false, error: 'not_listening' };
          if (alerted) return { ok: false, error: 'already_alerted' };
          if (changed) return { ok: false, error: 'change_limit' };
          const visit = await visits.ownUpcomingVisit(activity_id);
          if (!visit) return { ok: false, error: 'unknown_appointment' };
          const durationMinutes = Math.round(
            (visit.endsAt.getTime() - visit.startsAt.getTime()) / 60_000,
          );
          let outcome: CommandResult | null = null;
          let ran = false;
          let denied = false;
          try {
            await withScheduledAppointment(
              deps.db, job.accountId, job.leadId, activity_id,
              async (tx, lockedStartsAt) => {
                if (!(await lockListeningLead(tx, job.accountId, job.leadId))) {
                  denied = true;
                  return;
                }
                ran = true;
                const cancelled = await executeCommand(tx, 'appointment.cancel', {
                  activity_id,
                }, {
                  ...assistantCtx,
                  idempotencyKey: changeKey,
                }, deps.handlers) as { activity_id: string };
                const oldSlot: Slot = {
                  startsAt: lockedStartsAt,
                  endsAt: new Date(lockedStartsAt.getTime() + durationMinutes * 60_000),
                };
                const told = await sendFixedText(
                  tx, cancelledConfirmation(oldSlot, locale, timeZone, language, visit.online, timeZone !== visit.timeZone),
                );
                await sendAlertInTx(tx, cancelNote({
                  oldStartsAt: lockedStartsAt,
                  propertyName: visit.propertyName,
                  told,
                  locale,
                  timeZone,
                }));
                outcome = { ok: true, output: cancelled };
              },
            );
          } catch (error) {
            if (error instanceof CommandError) return { ok: false, error: error.code };
            throw error;
          }
          if (denied) {
            notListening = true;
            return { ok: false, error: 'not_listening' };
          }
          if (!ran || outcome === null) return { ok: false, error: 'unknown_appointment' };
          changed = true;
          return outcome;
        }),
      }),
      qualify: tool({
        description: 'Guarda los datos de calificación que el lead ha confirmado.',
        inputSchema: qualificationFields,
        execute: guarded(async (fields) => runListeningCommand('lead.qualify', {
          lead_id: job.leadId, ...fields,
        }, qualifyKey(fields as Record<string, unknown>))),
      }),
      tag_conversation: tool({
        description: 'Etiqueta la conversación para el equipo. Llámala en cuanto el lead muestre uno de estos casos: complaint = se queja del servicio; legal = asunto legal; broker = es agente o corredor que ofrece sus servicios, busca clientes o quiere colaborar; seller = tiene un inmueble propio que quiere vender o dar en renta. La etiqueta es solo para el equipo: no la menciones y sigue la conversación.',
        inputSchema: conversationTag.input.omit({ lead_id: true }),
        execute: guarded(async ({ tag }) => {
          const result = await runListeningCommand('conversation.tag', {
            lead_id: job.leadId, tag,
          }, messageKey(`tag:${tag}`));
          if (!result.ok) return result;
          const tags = (result.output as { tags: string[] }).tags;
          for (const value of tags) {
            if ((value === 'complaint' || value === 'legal') && !initialTags.has(value)) {
              sensitiveTags.add(value);
            }
          }
          return { ok: true, ...result.output as { tags: unknown[] } };
        }),
      }),
      opt_out: tool({
        description: 'Registra que el lead confirmó claramente que no quiere más mensajes.',
        inputSchema: leadOptOut.input.omit({ lead_id: true }),
        execute: guarded(async () => {
          const result = await withListeningLead(
            deps.db, job.accountId, job.leadId,
            async (tx) => runCommandInTx(
              tx, 'lead.opt_out', { lead_id: job.leadId }, messageKey('opt_out'),
            ),
          );
          if (result.ok) optedOut = true;
          return result;
        }),
      }),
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
      alert_human: tool({
        description:
          'Avisa a la persona que atiende el chat: escribe una o dos frases con lo que quiere el lead y lo que falta.',
        inputSchema: z.object({ note: z.string().trim().min(1).max(1000) }),
        execute: guarded(async ({ note }) => {
          if (changed) return { ok: true };
          if (alerted) return { ok: true };
          const result = await runListeningCommand('lead.handoff', {
            lead_id: job.leadId,
            reason: 'listening',
            note,
          }, alertKey);
          if (result.ok) alerted = true;
          return result;
        }),
      }),
    };

    const activeTools = optOutPending
      ? { opt_out: tools.opt_out, alert_human: tools.alert_human }
      : tools;

    const editedMessage = mediaContext.messages.find((message) => message.id === job.messageId);
    const history = buildHistoryMessages(mediaContext, config.contextFrom, renderLocale, timeZone);
    const card = leadCard(mediaContext, {
      locale: textLocale(language, locale),
      timeZone,
      labels: vocabulary.entries,
    });
    const messages = [
      {
        role: 'user' as const,
        content: LISTEN_PROMPT.leadData({
          now: new Date(),
          accountName: me.account.name,
          leadName: context.lead.name,
          presentation: '',
          agentName: context.lead.agentName ?? config.knobs.agent_name ?? null,
          qualification: context.lead.qualification,
          card,
          memory: context.memory,
          locale,
          timeZone,
          optOutPending,
          knobs: config.knobs,
          purpose: 'listen',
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

    try {
      await propagateAttributes({
        traceName: 'assistant.listen',
        userId: job.accountId,
        sessionId: job.leadId,
        tags: ['listen'],
        metadata: { prompt_version: LISTEN_PROMPT.version, purpose: 'listen' },
      }, () => generateText({
        model: deps.model,
        system: LISTEN_PROMPT.system({
          now: new Date(),
          mediaUnopened: media.unopened,
          historyMarks: historyHasMarks(mediaContext, config.contextFrom),
          historyDeleted: historyHasDeleted(mediaContext, config.contextFrom),
          ...(job.edit === undefined ? {} : {
            edit: { gate: 'listen' as const, oldText: job.edit.oldText, newText: editedMessage?.body ?? '' },
          }),
          accountName: me.account.name,
          leadName: context.lead.name,
          presentation: '',
          agentName: context.lead.agentName ?? config.knobs.agent_name ?? null,
          qualification: context.lead.qualification,
          memory: context.memory,
          locale,
          timeZone,
          optOutPending,
          knobs: config.knobs,
          purpose: 'listen',
          hostContext: context.lead.context,
          propertyBrief: anchoredPropertyBrief,
          greeted: context.greeted,
          startedBy: context.startedBy,
        }),
        messages,
        tools: activeTools,
        toolCallConcurrency: 1,
        abortSignal: AbortSignal.timeout(60_000),
        maxRetries: 0,
        onStepFinish: async ({ usage }) => {
          await recordTokenUsage(deps.db, systemCtx, deps.handlers, usage);
        },
        stopWhen: [
          () => notListening || changed,
          hasToolCall('opt_out'),
          hasToolCall('alert_human'),
          isStepCount(pace.max_steps),
        ],
      }));
    } catch (error) {
      await alertSensitiveTags();
      if (notListening) return { status: 'skipped', reason: 'not listening' };
      if (unavailableStatus(error) !== null) {
        console.log(JSON.stringify({ event: 'assistant_model_unavailable', lead_id: job.leadId }));
        return { status: 'skipped', reason: 'model unavailable' };
      }
      throw error;
    }

    if (fatal !== null) {
      await alertSensitiveTags();
      throw fatal;
    }
    if (optedOut) return { status: 'opted_out' };
    if (notListening) return { status: 'skipped', reason: 'not listening' };
    if (sensitiveTags.size > 0 && !alerted) {
      await sendAlertOutside(sensitiveTagNote(sensitiveTags));
      if (notListening) return { status: 'skipped', reason: 'not listening' };
    }
    // The model's final text is discarded: nothing it writes reaches the lead.
    return { status: 'listened' };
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

