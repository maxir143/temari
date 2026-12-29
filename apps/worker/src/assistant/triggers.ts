import {
  appointmentBookedV1,
  appointmentCompletedV1,
  appointmentUpdatedV1,
  assistantDueV1,
  DEFAULT_ASSISTANT_KNOBS,
  leadAssistantResumedV1,
  leadHandedOffV1,
  leadIngestedV1,
  messageEditedV1,
  messageReceivedV1,
  accountFromSource,
  resolveFollowUp,
  resolveQuietHours,
  type AssistantDuePurpose,
  type AssistantKnobs,
  type CommandName,
  type EventEnvelope,
  type EventType,
  resolvePace,
  type ModelSlot,
} from '@temari/contracts';
import {
  executeCommand,
  loadAppointment,
  loadAssistantContext,
  loadAssistantTurn,
  loadEditedMessage,
  withScheduledAppointment,
  loadConversationConfig,
  nextSendableAt,
  nextTeamOpenAt,
  resolveLeadIdForAccount,
  type AssistantContext,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import { RetryableError } from '@temari/adapters';
import type { LanguageModel } from 'ai';
import { runAssistant, type AssistantRunDeps, type AssistantRunResult } from './run.ts';
import { runListening } from './listen.ts';
import { gateEdit } from './edit-gate.ts';
import { liveMessages, loadRunConfig, recordTokenUsage } from './shared.ts';
import { formatDay, localDay, nextDay, zoneLabel } from './scheduling.ts';
import { leadLanguageOf, type LeadLanguage } from './language.ts';
import type { LeadMediaDeps } from './lead-media.ts';

type Subscriber = (envelope: EventEnvelope) => Promise<void>;

export type AssistantModelSource = Pick<
  AssistantRunDeps, 'model' | 'modelId' | 'slot' | 'provider' | 'decisionModel' | 'consentModel'
>;

/** Tests pass a model directly; the worker resolves one per account and slot. */
export type AssistantSubscriberDeps = {
  db: Db;
  model?: LanguageModel;
  modelId?: string;
  modelFor?: (accountId: string, slot: ModelSlot) => Promise<AssistantModelSource | null>;
  handlers?: Partial<Record<CommandName, Handler>>;
  hostTools?: AssistantRunDeps['hostTools'];
  now?: () => Date;
  sleep?: AssistantRunDeps['sleep'];
  signal?: AssistantRunDeps['signal'];
  /** Inbound photos and voice notes are read when the account binds the images or transcripts slot. */
  media?: LeadMediaDeps;
};

type ResolvedFollowUp = ReturnType<typeof resolveFollowUp>;

const VISIT_REMINDER_OFFSETS_HOURS = [24, 2] as const;
/** A handed-off lead nobody answers is reported this long after the handoff, or after the team's next opening. */
const HANDOFF_CHECK_MINUTES = 60;
/** A lead waiting on the chat is answered at once, quiet hours included, for this long after the ingest. */
const LEAD_WAITING_MS = 10 * 60_000;

function handoffHoursFor(followUp: ResolvedFollowUp, step: number): number | null {
  return followUp.steps_hours.length === step ? followUp.handoff_after_hours : null;
}

/** The reminder's clock in the response timezone, with the zone's name after it when the zone is named. */
function reminderClock(startsAt: Date, timeZone: string, language: LeadLanguage, zoneTagged: boolean): string {
  const clock = new Intl.DateTimeFormat('es-MX', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(startsAt);
  return zoneTagged ? `${clock} (${zoneLabel(startsAt, timeZone, language === 'en' ? 'en' : 'es')})` : clock;
}

/** An online meeting's reminder; the link is added only when the visit has one. */
function onlineReminderBody(
  step: number,
  startsAt: Date,
  timeZone: string,
  current: Date,
  language: LeadLanguage,
  link: string | null,
  zoneTagged: boolean,
): string {
  const day = formatDay(startsAt.getTime(), language === 'en' ? 'en-US' : 'es-MX', timeZone);
  const time = reminderClock(startsAt, timeZone, language, zoneTagged);
  const en = language === 'en';
  // The link goes last, alone on its own line, so chat apps keep it whole.
  const linkBlock = link === null ? '' : `\n${en ? 'Join here' : 'Entra aquí'}:\n${link}`;
  if (step === 0) {
    const visitDay = localDay(startsAt.getTime(), timeZone);
    const today = localDay(current.getTime(), timeZone);
    const change = en ? 'If you need to change it, reply here.' : 'Si necesitas cambiarla, respóndenos por aquí.';
    const when = visitDay === today ? 'today' : visitDay === nextDay(today) ? 'tomorrow' : 'other';
    if (en) {
      const dayPart = when === 'other' ? `on ${day}` : `${when}, ${day}`;
      return `Hi, a reminder of your online meeting ${dayPart} at ${time}. ${change}${linkBlock}`;
    }
    const dayPart = when === 'today' ? `de hoy, ${day}` : when === 'tomorrow' ? `de mañana, ${day}` : `del ${day}`;
    return `Hola, te recordamos tu reunión en línea ${dayPart} a las ${time}. ${change}${linkBlock}`;
  }
  return en
    ? `Hi, we expect you today at ${time} for your online meeting.${linkBlock}`
    : `Hola, te esperamos hoy a las ${time} para tu reunión en línea.${linkBlock}`;
}

function visitReminderBody(
  step: number,
  startsAt: Date,
  timeZone: string,
  current: Date,
  language: LeadLanguage,
  online: { link: string | null } | null = null,
  zoneTagged = false,
): string {
  if (online !== null) return onlineReminderBody(step, startsAt, timeZone, current, language, online.link, zoneTagged);
  const day = formatDay(startsAt.getTime(), language === 'en' ? 'en-US' : 'es-MX', timeZone);
  const time = reminderClock(startsAt, timeZone, language, zoneTagged);
  if (step === 0) {
    const visitDay = localDay(startsAt.getTime(), timeZone);
    const today = localDay(current.getTime(), timeZone);
    const isToday = visitDay === today;
    const isTomorrow = visitDay === nextDay(today);
    if (language === 'en') {
      if (isToday) {
        return `Hi, a reminder of your visit today, ${day} at ${time}. If you need to change it, reply here.`;
      }
      if (isTomorrow) {
        return `Hi, a reminder of your visit tomorrow, ${day} at ${time}. If you need to change it, reply here.`;
      }
      return `Hi, a reminder of your visit on ${day} at ${time}. If you need to change it, reply here.`;
    }
    if (isToday) {
      return `Hola, te recordamos tu visita de hoy, ${day} a las ${time}. Si necesitas cambiarla, respóndenos por aquí.`;
    }
    if (isTomorrow) {
      return `Hola, te recordamos tu visita de mañana, ${day} a las ${time}. Si necesitas cambiarla, respóndenos por aquí.`;
    }
    return `Hola, te recordamos tu visita del ${day} a las ${time}. Si necesitas cambiarla, respóndenos por aquí.`;
  }
  if (language === 'en') {
    return `Hi, we expect you today at ${time} for your visit. If something comes up, let us know here.`;
  }
  return `Hola, te esperamos hoy a las ${time} para tu visita. Si surge algo, avísanos por aquí.`;
}

export function createAssistantSubscribers<T extends AssistantSubscriberDeps>({
  db,
  model,
  modelId,
  modelFor,
  handlers,
  hostTools,
  media,
  now = () => new Date(),
  sleep,
  signal,
}: T): Partial<Record<EventType, Subscriber[]>> {
  function firstContactGuard(leadId: string, firstContact?: boolean) {
    return (context: AssistantContext): boolean => {
      const allowed = firstContact === true
        || (firstContact !== false && context.firstContact === 'auto');
      if (!allowed) {
        console.log(JSON.stringify({
          event: 'assistant_first_contact_skipped',
          lead_id: leadId,
          reason: firstContact === false ? 'lead_override' : 'account_off',
        }));
      }
      return allowed;
    };
  }

  async function resolveRun(
    accountId: string,
    leadId: string,
    guard?: (context: AssistantContext) => boolean,
  ): Promise<
    | { kind: 'ok'; resolved: AssistantModelSource; timezone: string }
    | { kind: 'inactive' }
    | { kind: 'skipped' }
    | { kind: 'no_model'; timezone: string }
  > {
    const context = await loadAssistantContext(db, accountId, leadId);
    if (!context || context.lead.assistantState !== 'active') return { kind: 'inactive' };
    if (guard && !guard(context)) return { kind: 'skipped' };

    const resolved = model && modelId ? { model, modelId } : await modelFor?.(accountId, 'chat');
    if (!resolved) {
      // No hosted key: a run without the account's own slot is skipped, never billed elsewhere.
      // shortcut: a skipped event is done, so configuring a slot later does not replay it.
      console.log(JSON.stringify({ event: 'assistant_model_unavailable', lead_id: leadId }));
      return { kind: 'no_model', timezone: context.timezone };
    }
    return { kind: 'ok', resolved, timezone: context.timezone };
  }

  function scheduleContext(
    accountId: string,
    envelope: EventEnvelope,
    keySuffix = '',
  ): CommandContext {
    return {
      accountId,
      actor: { type: 'system', id: 'worker' },
      correlationId: envelope.id,
      idempotencyKey: `assistant.schedule:${envelope.id}${keySuffix}`,
    };
  }

  async function conversationKnobs(accountId: string, leadId: string): Promise<AssistantKnobs> {
    try {
      return (await loadConversationConfig(db, accountId, leadId)).knobs;
    } catch (error) {
      if (error instanceof Error && error.message === 'conversation not found') {
        return DEFAULT_ASSISTANT_KNOBS;
      }
      throw error;
    }
  }

  async function scheduleNext(
    accountId: string,
    envelope: EventEnvelope,
    leadId: string,
    knobs: AssistantKnobs,
    options: { step: number; silenceFrom: Date; afterMessageId?: string; timezone: string },
  ): Promise<void> {
    const followUp = resolveFollowUp(knobs);
    const quietHours = resolveQuietHours(knobs);
    let hours: number | null = null;
    if (options.step < followUp.steps_hours.length) {
      hours = followUp.steps_hours[options.step]!;
    } else if (followUp.handoff_after_hours !== null && options.step === followUp.steps_hours.length) {
      hours = followUp.handoff_after_hours;
    }
    if (hours === null) return;
    const at = nextSendableAt(
      new Date(options.silenceFrom.getTime() + hours * 3_600_000),
      options.timezone,
      quietHours,
    );
    await executeCommand(db, 'assistant.schedule', {
      lead_id: leadId,
      purpose: 'follow_up',
      step: options.step,
      silence_from: options.silenceFrom.toISOString(),
      ...(options.afterMessageId === undefined ? {} : { after_message_id: options.afterMessageId }),
      at: at.toISOString(),
    }, scheduleContext(accountId, envelope), handlers);
  }

  async function startChain(
    accountId: string,
    envelope: EventEnvelope,
    leadId: string,
    result: AssistantRunResult,
    timezone: string,
  ): Promise<void> {
    if (
      result.messageId === undefined
      || (result.status !== 'replied' && result.status !== 'skipped')
    ) return;
    // A skipped result carries an anchor only when a retry recovers a reply that
    // committed before its chain was scheduled; the schedule idempotency key dedupes
    // the original attempt.
    const knobs = await conversationKnobs(accountId, leadId);
    await scheduleNext(accountId, envelope, leadId, knobs, {
      step: 0,
      silenceFrom: now(),
      afterMessageId: result.messageId,
      timezone,
    });
  }

  /** Reschedule a due step fired inside quiet hours; true when it was deferred. */
  async function deferIfQuiet(
    accountId: string,
    envelope: EventEnvelope,
    leadId: string,
    purpose: AssistantDuePurpose,
    step: number,
    due: {
      silence_from?: string;
      after_message_id?: string;
      activity_id?: string;
      first_contact?: boolean;
      starts_at?: string;
    },
    timezone: string,
    current: Date,
  ): Promise<boolean> {
    const knobs = await conversationKnobs(accountId, leadId);
    const sendableAt = nextSendableAt(current, timezone, resolveQuietHours(knobs));
    if (sendableAt.getTime() <= current.getTime()) return false;
    await executeCommand(db, 'assistant.schedule', {
      lead_id: leadId,
      purpose,
      step,
      ...(due.activity_id === undefined ? {} : { activity_id: due.activity_id }),
      ...(due.silence_from === undefined ? {} : { silence_from: due.silence_from }),
      ...(due.after_message_id === undefined ? {} : { after_message_id: due.after_message_id }),
      ...(due.first_contact === undefined ? {} : { first_contact: due.first_contact }),
      ...(due.starts_at === undefined ? {} : { starts_at: due.starts_at }),
      at: sendableAt.toISOString(),
    }, scheduleContext(accountId, envelope), handlers);
    return true;
  }

  /** A visit time is known: schedule the 24h and 2h reminders inside the send window. */
  async function scheduleVisitReminders(
    accountId: string,
    envelope: EventEnvelope,
    input: { activityId: string; leadId: string; startsAt: string },
  ): Promise<void> {
    const context = await loadAssistantContext(db, accountId, input.leadId);
    if (!context) return;
    const quietHours = resolveQuietHours(await conversationKnobs(accountId, input.leadId));
    const current = now();
    const startsAt = new Date(input.startsAt);
    for (const [step, hours] of VISIT_REMINDER_OFFSETS_HOURS.entries()) {
      const target = new Date(startsAt.getTime() - hours * 3_600_000);
      if (target.getTime() < current.getTime()) continue;
      const at = nextSendableAt(target, context.timezone, quietHours);
      if (at.getTime() >= startsAt.getTime()) continue;
      await executeCommand(db, 'assistant.schedule', {
        lead_id: input.leadId,
        purpose: 'visit_reminder',
        step,
        activity_id: input.activityId,
        starts_at: startsAt.toISOString(),
        at: at.toISOString(),
      }, scheduleContext(
        accountId,
        envelope,
        `:visit_reminder:${startsAt.toISOString()}:${step}`,
      ), handlers);
    }
  }

  /** A visit was booked: schedule the 24h and 2h reminders inside the send window. */
  async function visitBooked(envelope: EventEnvelope): Promise<void> {
    const { activity_id, lead_id, starts_at } = appointmentBookedV1.data.parse(envelope.data);
    if (lead_id === null) return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const resolvedLeadId = await resolveLeadIdForAccount(db, accountId, lead_id);
    await scheduleVisitReminders(accountId, envelope, {
      activityId: activity_id,
      leadId: resolvedLeadId,
      startsAt: starts_at,
    });
  }

  /** A visit moved to a new time: schedule reminders again for the new starts_at. */
  async function visitUpdated(envelope: EventEnvelope): Promise<void> {
    const { activity_id, lead_id, starts_at, previous_starts_at } =
      appointmentUpdatedV1.data.parse(envelope.data);
    if (lead_id === null) return;
    if (new Date(starts_at).getTime() === new Date(previous_starts_at).getTime()) return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const resolvedLeadId = await resolveLeadIdForAccount(db, accountId, lead_id);
    await scheduleVisitReminders(accountId, envelope, {
      activityId: activity_id,
      leadId: resolvedLeadId,
      startsAt: starts_at,
    });
  }

  /** A missed visit: offer the lead a new time through the assistant. */
  async function runRebook(
    accountId: string,
    envelope: EventEnvelope,
    leadId: string,
    activityId: string,
    step: number,
  ): Promise<void> {
    const appointment = await loadAppointment(db, accountId, activityId);
    if (!appointment || appointment.leadId !== leadId || appointment.kind !== 'appointment') return;
    const run = await resolveRun(accountId, leadId);
    if (run.kind !== 'ok') return;

    const current = now();
    if (await deferIfQuiet(accountId, envelope, leadId, 'rebook', step, { activity_id: activityId }, run.timezone, current)) return;

    const result = await runAssistant({ db, ...run.resolved, handlers, hostTools, media, now, sleep, signal }, {
      accountId,
      leadId,
      purpose: 'rebook',
      visitStartsAt: appointment.startsAt,
      activityId,
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
    await startChain(accountId, envelope, leadId, result, run.timezone);
  }

  /** A visit was missed: start the re-book offer. */
  async function appointmentCompleted(envelope: EventEnvelope): Promise<void> {
    const { activity_id, lead_id, outcome } = appointmentCompletedV1.data.parse(envelope.data);
    if (outcome !== 'no_show') return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const resolvedLeadId = await resolveLeadIdForAccount(db, accountId, lead_id);
    await runRebook(accountId, envelope, resolvedLeadId, activity_id, 0);
  }

  /** A human resumed the assistant: answer a still-unanswered newest inbound once. */
  async function resume(envelope: EventEnvelope): Promise<void> {
    const { lead_id: eventLeadId, cause } = leadAssistantResumedV1.data.parse(envelope.data);
    if (cause === 'no_show') return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const lead_id = await resolveLeadIdForAccount(db, accountId, eventLeadId);
    const turn = await loadAssistantTurn(db, accountId, lead_id);
    if (!turn?.newestInbound || turn.answered) return;

    const run = await resolveRun(accountId, lead_id);
    if (run.kind !== 'ok') return;

    const result = await runAssistant({ db, ...run.resolved, handlers, hostTools, media, now, sleep, signal }, {
      accountId,
      leadId: lead_id,
      purpose: 'reply',
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
    await startChain(accountId, envelope, lead_id, result, run.timezone);
  }

  /** A lead wrote in: answer on the owned conversation. */
  async function answer(envelope: EventEnvelope): Promise<void> {
    const event = messageReceivedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const lead_id = await resolveLeadIdForAccount(db, accountId, event.lead_id);

    const run = await resolveRun(accountId, lead_id);
    if (run.kind !== 'ok') return;

    const result = await runAssistant({ db, ...run.resolved, handlers, hostTools, media, now, sleep, signal }, {
      accountId,
      leadId: lead_id,
      purpose: 'reply',
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
    await startChain(accountId, envelope, lead_id, result, run.timezone);
  }

  /** A lead wrote while handed off and listening: watch and act without replying. */
  async function listen(envelope: EventEnvelope): Promise<void> {
    const event = messageReceivedV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const lead_id = await resolveLeadIdForAccount(db, accountId, event.lead_id);
    const message_id = event.message_id;

    const context = await loadAssistantContext(db, accountId, lead_id);
    if (!context) return;
    if (context.lead.assistantState !== 'handoff') return;
    if (context.lead.stage === 'trash' || context.lead.stage === 'discarded') return;
    if (!context.conversations.some((conversation) => conversation.listening)) return;

    const resolved = model && modelId ? { model, modelId } : await modelFor?.(accountId, 'chat');
    if (!resolved) {
      console.log(JSON.stringify({ event: 'assistant_model_unavailable', lead_id }));
      return;
    }
    const result = await runListening({ db, ...resolved, handlers, media }, {
      accountId,
      leadId: lead_id,
      messageId: message_id,
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
  }

  /**
   * A lead edited an inbound message. One decision call (edit-gate.ts) says whether the change
   * needs nothing, a saved fact, or a reply: a reply runs the edit run on an active lead, and a
   * lead in handoff with listening on gets the listening run for that version.
   */
  async function edited(envelope: EventEnvelope): Promise<void> {
    const event = messageEditedV1.data.parse(envelope.data);
    if (event.direction !== 'inbound' || event.logged) return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const lead_id = await resolveLeadIdForAccount(db, accountId, event.lead_id);

    const edit = await loadEditedMessage(db, accountId, event.message_id);
    // A newer version has its own event and reads the newest text.
    if (!edit || edit.version !== event.version || edit.previousBody === null) return;
    // Back to the text the assistant answered: nothing the reply reads changed, so no call.
    if (edit.previousBody === edit.body) return;
    const config = await loadRunConfig(db, accountId, lead_id);
    const turn = await loadAssistantTurn(db, accountId, lead_id, {
      messageLimit: resolvePace(config.knobs).context_messages,
    });
    if (!turn) return;
    const { context } = turn;
    // Outside the window the model never reads the edit; the old text is not in the chat any more.
    if (!context.messages.some((message) => message.id === event.message_id)) return;
    if (context.lead.stage === 'trash' || context.lead.stage === 'discarded') return;
    if (context.conversations.some((conversation) => conversation.optOutRequestedAt !== null)) return;
    const listening = context.lead.assistantState === 'handoff'
      && context.conversations.some((conversation) => conversation.listening);
    if (!listening) {
      if (context.lead.assistantState !== 'active') return;
      // A reply still to send reads the new text; it needs no edit run.
      if (turn.newestInbound !== null && !turn.answered) return;
    }

    const resolved: Pick<AssistantModelSource, 'model' | 'modelId' | 'decisionModel'> | null | undefined =
      model && modelId ? { model, modelId } : await modelFor?.(accountId, 'chat');
    if (!resolved) {
      console.log(JSON.stringify({ event: 'assistant_model_unavailable', lead_id }));
      return;
    }
    const gate = await gateEdit({
      model: resolved.decisionModel ?? resolved.model,
      messages: liveMessages(context.messages).filter((message) => !config.contextFrom || message.createdAt >= config.contextFrom),
      oldText: edit.previousBody,
      newText: edit.body,
      ...(signal === undefined ? {} : { abortSignal: signal }),
    });
    if (gate === null) return;
    console.log(JSON.stringify({ event: 'assistant_edit_gate', lead_id, answer: gate.answer }));
    await recordTokenUsage(db, {
      accountId,
      actor: { type: 'system', id: 'worker' },
      correlationId: envelope.id,
    }, handlers, gate.usage);
    if (gate.answer === 'nothing') return;

    if (listening) {
      const result = await runListening({ db, ...resolved, handlers, media }, {
        accountId,
        leadId: lead_id,
        messageId: event.message_id,
        edit: { version: edit.version, oldText: edit.previousBody },
        correlationId: envelope.id,
      });
      if (result.status === 'busy') throw new RetryableError('assistant lease busy');
      return;
    }

    const result = await runAssistant({ db, ...resolved, handlers, hostTools, media, now, sleep, signal }, {
      accountId,
      leadId: lead_id,
      purpose: 'edit',
      edit: {
        messageId: event.message_id,
        version: edit.version,
        oldText: edit.previousBody,
        olderTexts: edit.olderBodies,
        gate: gate.answer,
      },
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
    await startChain(accountId, envelope, lead_id, result, context.timezone);
  }

  /** A new lead arrived: make first contact; csv imports must not message old leads. */
  async function firstContact(envelope: EventEnvelope): Promise<void> {
    const { lead_id: eventLeadId, source, first_contact, lead_waiting } = leadIngestedV1.data.parse(envelope.data);
    if (source === 'csv') return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const lead_id = await resolveLeadIdForAccount(db, accountId, eventLeadId);

    const run = await resolveRun(accountId, lead_id, firstContactGuard(lead_id, first_contact));
    if (run.kind !== 'ok') return;

    // Pin the session before reading opener so the active version that would
    // govern the run decides it; an existing pin stays untouched.
    await executeCommand(db, 'conversation.ensure', { lead_id }, {
      accountId,
      actor: { type: 'system', id: 'worker' },
      correlationId: envelope.id,
    }, handlers);
    if ((await loadConversationConfig(db, accountId, lead_id)).knobs.opener === 'lead') return;

    const current = now();
    const waiting = lead_waiting === true && current.getTime() - new Date(envelope.time).getTime() < LEAD_WAITING_MS;
    if (!waiting && await deferIfQuiet(accountId, envelope, lead_id, 'first_contact', 0, first_contact === undefined ? {} : { first_contact }, run.timezone, current)) return;

    const result = await runAssistant({ db, ...run.resolved, handlers, hostTools, media, now, sleep, signal }, {
      accountId,
      leadId: lead_id,
      purpose: 'first_contact',
      ...(waiting ? { leadWaiting: true } : {}),
      correlationId: envelope.id,
    });
    if (result.status === 'busy') throw new RetryableError('assistant lease busy');
    await startChain(accountId, envelope, lead_id, result, run.timezone);
  }

  /** A lead was handed off to a person: schedule its one unanswered check. A human's own reply is already the answer. */
  async function handoffCheck(envelope: EventEnvelope): Promise<void> {
    const { lead_id, reason, repeat } = leadHandedOffV1.data.parse(envelope.data);
    if (repeat || reason === 'human replied') return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('handoff event has no account');
    const handedOffAt = new Date(envelope.time);
    const opening = await nextTeamOpenAt(db, accountId, lead_id, handedOffAt);
    const at = new Date((opening?.startsAt ?? handedOffAt).getTime() + HANDOFF_CHECK_MINUTES * 60_000);
    await executeCommand(db, 'assistant.schedule', {
      lead_id,
      purpose: 'handoff_check',
      step: 0,
      handed_off_at: handedOffAt.toISOString(),
      handoff_reason: reason,
      at: at.toISOString(),
    }, scheduleContext(accountId, envelope), handlers);
  }

  /** A scheduled assistant step is due. */
  async function due(envelope: EventEnvelope): Promise<void> {
    const { lead_id: eventLeadId, purpose, step, activity_id, silence_from, after_message_id, first_contact, starts_at, handed_off_at, handoff_reason } = assistantDueV1.data.parse(envelope.data);
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('assistant event has no account');
    const lead_id = await resolveLeadIdForAccount(db, accountId, eventLeadId);

    // The check reports a handoff nobody answered; it sends nothing to the lead.
    if (purpose === 'handoff_check') {
      if (handed_off_at === undefined || handoff_reason === undefined) return;
      await executeCommand(db, 'lead.handoff_check', {
        lead_id,
        handed_off_at,
        reason: handoff_reason,
      }, {
        accountId,
        actor: { type: 'system', id: 'worker' },
        correlationId: envelope.id,
        idempotencyKey: `lead.handoff_check:${lead_id}:${handed_off_at}`,
      }, handlers);
      return;
    }

    const current = now();
    const silenceFrom = new Date(silence_from ?? current.toISOString());

    // A visit reminder is a notice about a booked visit, not a model turn: no lease,
    // no model slot, and it still goes out while the lead is in handoff.
    if (purpose === 'visit_reminder') {
      if (activity_id === undefined || starts_at === undefined) return;
      const context = await loadAssistantContext(db, accountId, lead_id);
      if (!context) return;
      if (context.lead.assistantState === 'opted_out' || context.lead.stage === 'trash' || context.lead.stage === 'discarded') return;
      const dueStartsAt = new Date(starts_at);
      const appointment = await loadAppointment(db, accountId, activity_id);
      if (
        !appointment
        || appointment.leadId !== lead_id
        || appointment.kind !== 'appointment'
        || appointment.status !== 'scheduled'
        || appointment.startsAt.getTime() !== dueStartsAt.getTime()
      ) return;
      if (await deferIfQuiet(accountId, envelope, lead_id, purpose, step, { activity_id, starts_at }, context.timezone, current)) return;
      const { language } = await conversationKnobs(accountId, lead_id);
      // The status re-check and the send share one transaction: the row lock
      // makes a concurrent appointment.cancel commit before the check or after
      // the send, never between them.
      await withScheduledAppointment(db, accountId, lead_id, activity_id, async (tx, startsAt) => {
        if (startsAt.getTime() <= current.getTime()) return;
        if (startsAt.getTime() !== dueStartsAt.getTime()) return;
        await executeCommand(tx, 'message.reply', {
          lead_id,
          body: visitReminderBody(
            step, startsAt, context.responseTimezone, current, leadLanguageOf(liveMessages(context.messages), context.lead.language, language),
            appointment.mode === 'online' ? { link: appointment.meetingUrl } : null,
            context.responseTimezone !== appointment.calendarTimezone,
          ),
        }, {
          accountId,
          actor: { type: 'assistant', id: 'assistant' },
          scopes: ['leads:write'],
          correlationId: envelope.id,
          idempotencyKey: `visit_reminder:${activity_id}:${startsAt.toISOString()}:${step}`,
          automation: { category: 'visit_reminder', activityId: activity_id },
        }, handlers);
      });
      return;
    }

    if (purpose === 'rebook') {
      if (activity_id === undefined) return;
      await runRebook(accountId, envelope, lead_id, activity_id, step);
      return;
    }

    // The final handoff is a plain command: it must run even when the account has no model slot.
    if (purpose === 'follow_up') {
      const knobs = await conversationKnobs(accountId, lead_id);
      const followUp = resolveFollowUp(knobs);
      const handoffHours = handoffHoursFor(followUp, step);
      // The final step is a handoff only once its preset deadline has come, so a step
      // scheduled under a previous preset is not reinterpreted by a knob change.
      if (
        handoffHours !== null
        && silenceFrom.getTime() + handoffHours * 3_600_000 <= current.getTime()
      ) {
        const turn = await loadAssistantTurn(db, accountId, lead_id);
        if (!turn) return;
        if (await deferIfQuiet(accountId, envelope, lead_id, purpose, step, { silence_from: silenceFrom.toISOString(), after_message_id }, turn.context.timezone, current)) return;
        if (turn.context.lead.assistantState !== 'active' || turn.context.lead.stage === 'trash' || turn.context.lead.stage === 'discarded' || turn.newestMessageId !== after_message_id) return;
        // shortcut: the final handoff runs without the lease; a lead writing in the same second may still be handed off, move it under runAssistant if pilots show it.
        await executeCommand(db, 'lead.handoff', {
          lead_id,
          reason: 'no reply',
        }, {
          accountId,
          actor: { type: 'assistant', id: 'assistant' },
          scopes: ['leads:write'],
          correlationId: envelope.id,
        }, handlers);
        return;
      }
    }

    const run = await resolveRun(accountId, lead_id, purpose === 'first_contact' ? firstContactGuard(lead_id, first_contact) : undefined);
    if (run.kind === 'skipped' || run.kind === 'inactive') return;
    if (run.kind === 'no_model') {
      if (purpose === 'follow_up') {
        const knobs = await conversationKnobs(accountId, lead_id);
        const followUp = resolveFollowUp(knobs);
        const handoffHours = handoffHoursFor(followUp, step);
        // Without a hosted slot intermediate steps stay silent, but the chain still
        // advances so its final handoff, which needs no model, happens.
        if (step < followUp.steps_hours.length || handoffHours !== null) {
          await scheduleNext(accountId, envelope, lead_id, knobs, {
            step: handoffHours !== null ? step : step + 1,
            silenceFrom,
            ...(after_message_id === undefined ? {} : { afterMessageId: after_message_id }),
            timezone: run.timezone,
          });
        }
      }
      return;
    }

    if (await deferIfQuiet(accountId, envelope, lead_id, purpose, step, { silence_from: silenceFrom.toISOString(), after_message_id, ...(first_contact === undefined ? {} : { first_contact }) }, run.timezone, current)) return;

    if (purpose === 'first_contact') {
      const result = await runAssistant({ db, ...run.resolved, handlers, hostTools, media, now, sleep, signal }, {
        accountId,
        leadId: lead_id,
        purpose: 'first_contact',
        correlationId: envelope.id,
      });
      if (result.status === 'busy') throw new RetryableError('assistant lease busy');
      await startChain(accountId, envelope, lead_id, result, run.timezone);
      return;
    }

    const knobs = await conversationKnobs(accountId, lead_id);
    const followUp = resolveFollowUp(knobs);
    const handoffStep = handoffHoursFor(followUp, step) !== null;
    if (step < followUp.steps_hours.length || handoffStep) {
      const result = await runAssistant({ db, ...run.resolved, handlers, hostTools, media, now, sleep, signal }, {
        accountId,
        leadId: lead_id,
        purpose: 'follow_up',
        ...(after_message_id === undefined ? {} : { afterMessageId: after_message_id }),
        correlationId: envelope.id,
      });
      if (result.status === 'busy') throw new RetryableError('assistant lease busy');
      // An early handoff step reschedules the handoff event from the same silence_from
      // origin; a skipped result with a recovered anchor also advances the chain.
      if (result.messageId !== undefined) {
        await scheduleNext(accountId, envelope, lead_id, knobs, {
          step: handoffStep ? step : step + 1,
          silenceFrom,
          afterMessageId: result.messageId,
          timezone: run.timezone,
        });
      }
      return;
    }
  }

  return {
    'temari.message.received.v1': [listen, answer],
    'temari.message.edited.v1': [edited],
    'temari.lead.assistant_resumed.v1': [resume],
    'temari.lead.handed_off.v1': [handoffCheck],
    'temari.lead.ingested.v1': [firstContact],
    'temari.assistant.due.v1': [due],
    'temari.appointment.booked.v1': [visitBooked],
    'temari.appointment.updated.v1': [visitUpdated],
    'temari.appointment.completed.v1': [appointmentCompleted],
  };
}
