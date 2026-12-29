import { DEFAULT_ASSISTANT_KNOBS, type CommandName } from '@temari/contracts';
import {
  executeCommand,
  loadConversationConfig,
  type AssistantContext,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';
import { APICallError, type ModelMessage } from 'ai';
import { loggedMessagePrefix, renderMessageText } from './thread.ts';

/** Status of a model failure that will not resolve itself; null means retry. */
export function unavailableStatus(error: unknown): string | null {
  if (!(error instanceof APICallError)) return null;
  const status = error.statusCode === undefined ? 'unknown' : String(error.statusCode);
  if (error.isRetryable === false) return status;
  if (error.statusCode === 401 || error.statusCode === 403) return status;
  if (error.statusCode === 429 && /insufficient_quota/i.test(error.responseBody ?? '')) {
    return status;
  }
  return null;
}

/** Why a model call failed at the provider and would be retried: a status, a timeout or a network error. Null for anything else, our own abort included. */
export function retryableModelFailure(error: unknown): string | null {
  if (error instanceof APICallError) {
    return error.statusCode === undefined ? 'network' : String(error.statusCode);
  }
  if (error instanceof Error && error.name === 'TimeoutError') return 'timeout';
  return null;
}

/** Pinned knobs per run; a lead with no session yet runs the built-in defaults. */
export async function loadRunConfig(db: Db, accountId: string, leadId: string) {
  try {
    return await loadConversationConfig(db, accountId, leadId);
  } catch (error) {
    if (error instanceof Error && error.message === 'conversation not found') {
      return { configId: null, version: null, knobs: DEFAULT_ASSISTANT_KNOBS, contextFrom: null };
    }
    throw error;
  }
}

/** Records one model step's token usage under the account's UTC day. */
export async function recordTokenUsage(
  db: Db,
  systemCtx: CommandContext,
  handlers: Partial<Record<CommandName, Handler>> | undefined,
  usage: { inputTokens?: number; outputTokens?: number },
): Promise<void> {
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return;
  try {
    await executeCommand(db, 'token_usage.record', {
      input_tokens: usage.inputTokens ?? 0,
      output_tokens: usage.outputTokens ?? 0,
    }, systemCtx, handlers);
  } catch {
    console.log(JSON.stringify({ event: 'token_usage.record_failed' }));
  }
}

/** The model's visible thread as messages; the cutover view filters only the prompt. */
export function buildHistoryMessages(
  context: AssistantContext,
  contextFrom: Date | null,
  locale: string,
  timeZone: string,
): ModelMessage[] {
  const visibleHistory = context.messages
    .filter((message) => !contextFrom || message.createdAt >= contextFrom)
    .filter((message) => message.direction === 'inbound' || message.status !== 'failed');
  return visibleHistory.length === 0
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
        content: `${message.logged
          ? loggedMessagePrefix({ createdAt: message.createdAt, channel: message.channel, service: message.service }, locale, timeZone)
          : ''}${renderMessageText(message.body, message.attachments, 2000)}`,
      }));
}
