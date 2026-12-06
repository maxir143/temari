import {
  appointmentBook,
  leadHandoff,
  leadOptOut,
  qualificationFields,
  type CommandName,
  type ModelSlot,
  type SecretProvider,
} from '@temari/contracts';
import {
  CommandError,
  countRecentAssistantReplies,
  executeCommand,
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
import { REPLY_PROMPT } from './prompts.ts';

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
  target: { channel: 'whatsapp' | 'sms' | 'email'; connectionId: string; to?: string };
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
      if (answered) return { status: 'skipped', reason: 'answered' };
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

    let replied = false;
    let handedOff = false;
    let optedOut = false;
    let refusedCode: string | null = null;
    let fatal: unknown = null;

    async function runCommand(
      name: 'message.send' | 'lead.qualify' | 'appointment.book' | 'lead.handoff' | 'lead.opt_out',
      input: unknown,
    ): Promise<CommandResult> {
      try {
        return { ok: true, output: await executeCommand(deps.db, name, input, assistantCtx, deps.handlers) };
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
      send_reply: tool({
        description: 'Envía un mensaje corto al lead por el canal actual.',
        inputSchema: z.object({ text: z.string().min(1).max(1000) }),
        execute: guarded(async ({ text }) => {
          if (replied) return { ok: false, error: 'already replied' };
          // Claim the one reply slot before awaiting: parallel tool calls must not both send.
          replied = true;
          let result: CommandResult;
          try {
            result = await runCommand('message.send', {
              lead_id: job.leadId,
              channel: job.target.channel,
              connection_id: job.target.connectionId,
              ...(job.target.to ? { to: job.target.to } : {}),
              body: text,
              ...(newestInbound
                ? { meta: { reply_to_message_id: newestInbound.id } }
                : {}),
            });
          } catch (error) {
            replied = false;
            throw error;
          }
          if (!result.ok) {
            replied = false;
            refusedCode = result.error;
            return result;
          }
          return { ok: true, message_id: result.output };
        }),
      }),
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
      book_appointment: tool({
        description: 'Reserva la visita en el horario elegido por el lead.',
        inputSchema: appointmentBook.input.pick({ user_id: true, starts_at: true }),
        execute: guarded(async ({ user_id, starts_at }) => runCommand('appointment.book', {
          lead_id: job.leadId,
          user_id,
          starts_at,
          duration_minutes: 60,
        })),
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
          hasToolCall('send_reply'),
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

    if (optedOut) return { status: 'opted_out' };
    if (refusedCode) {
      await executeCommand(deps.db, 'lead.handoff', {
        lead_id: job.leadId,
        reason: `send refused: ${refusedCode}`,
      }, assistantCtx, deps.handlers);
      return { status: 'handed_off' };
    }
    if (handedOff) return { status: 'handed_off' };
    if (replied) return { status: 'replied' };

    await executeCommand(deps.db, 'lead.handoff', {
      lead_id: job.leadId,
      reason: 'assistant produced no reply',
    }, assistantCtx, deps.handlers);
    return { status: 'handed_off' };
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
