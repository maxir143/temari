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
import { escapeLeadText, loggedMessagePrefix, renderMessageText } from './thread.ts';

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

/** Quoted text is cut to this many characters in the history line. */
const QUOTE_CHARS = 300;
/** A reaction's target text is cut to this many characters in the history line. */
const REACTION_CHARS = 100;

type AssistantMessage = AssistantContext['messages'][number];
type HistoryReaction = AssistantContext['reactions'][number];

/** Whose message a quote or reaction points at, in the model's words. */
function ownerPhrase(from: 'lead' | 'assistant' | 'team' | null): string {
  if (from === 'lead') return 'su propio mensaje';
  if (from === 'assistant') return 'tu mensaje';
  if (from === 'team') return 'un mensaje del equipo';
  return 'un mensaje';
}

/** A deleted message keeps its text in the history, marked: the lead no longer stands behind it. */
function deletedPrefix(direction: string): string {
  return direction === 'inbound' ? '[eliminado por el lead] ' : '[eliminado] ';
}

function quotePrefix(replyTo: NonNullable<AssistantMessage['replyTo']>): string {
  if (replyTo.text === null) return '[cita un mensaje que no tenemos] ';
  return `[cita ${ownerPhrase(replyTo.from)}: "${escapeLeadText(replyTo.text.slice(0, QUOTE_CHARS))}"] `;
}

function reactionLine(reaction: HistoryReaction): string {
  const text = escapeLeadText(reaction.text.slice(0, REACTION_CHARS));
  return `[el lead reaccionó ${reaction.emojis.join(' ')} a ${ownerPhrase(reaction.from)}: "${text}"]`;
}

/** The thread the model sees: messages after the cutover, and the reactions that fall in their span. */
function visibleWindow(context: AssistantContext, contextFrom: Date | null) {
  const messages = context.messages
    .filter((message) => !contextFrom || message.createdAt >= contextFrom)
    .filter((message) => message.direction === 'inbound' || message.status !== 'failed');
  const oldest = messages[0]?.createdAt;
  const reactions = oldest === undefined
    ? []
    : context.reactions.filter((reaction) => reaction.at >= oldest
      && (!contextFrom || reaction.at >= contextFrom));
  return { messages, reactions };
}

/** True when the model's history carries a quote or a reaction, so the prompt explains them. */
export function historyHasMarks(context: AssistantContext, contextFrom: Date | null): boolean {
  const { messages, reactions } = visibleWindow(context, contextFrom);
  return reactions.length > 0 || messages.some((message) => message.replyTo !== null);
}

/** The messages the guards and the language read: a deleted message is never the lead's words. */
export function liveMessages<T extends { deletedAt?: Date | null }>(messages: readonly T[]): T[] {
  return messages.filter((message) => !message.deletedAt);
}

/** True when the model's history carries a deleted message, so the prompt says it is context only. */
export function historyHasDeleted(context: AssistantContext, contextFrom: Date | null): boolean {
  return visibleWindow(context, contextFrom).messages.some((message) => message.deletedAt);
}

/** The model's visible thread as messages; the cutover view filters only the prompt. */
export function buildHistoryMessages(
  context: AssistantContext,
  contextFrom: Date | null,
  locale: string,
  timeZone: string,
): ModelMessage[] {
  const { messages: visibleHistory, reactions } = visibleWindow(context, contextFrom);
  if (visibleHistory.length === 0) {
    return [{
      role: 'user',
      // Stored thread, not the filtered window: a window of only failed
      // outbounds still counts as a conversation in progress.
      content: context.storedMessageCount === 0
        ? '(nuevo lead, primer contacto)'
        : '(la conversación continúa; usa la memoria)',
    }];
  }
  // Channel labels only when the window mixes channel and service pairs.
  const pairs = new Set(visibleHistory.map((message) => JSON.stringify([message.channel, message.service])));
  const labelChannels = pairs.size > 1;
  const history: ModelMessage[] = [];
  let pending = reactions;
  for (const message of visibleHistory) {
    // A reaction is its own user line, placed by its time; it never rides on an assistant line.
    while (pending.length > 0 && pending[0]!.at < message.createdAt) {
      history.push({ role: 'user', content: reactionLine(pending[0]!) });
      pending = pending.slice(1);
    }
    const prefix = [
      message.logged
        ? loggedMessagePrefix({ createdAt: message.createdAt, channel: message.channel, service: message.service }, locale, timeZone)
        : '',
      !message.logged && labelChannels ? `[${message.service ?? message.channel}] ` : '',
      message.deletedAt ? deletedPrefix(message.direction) : '',
      message.version > 1 ? `[editado, versión ${message.version}] ` : '',
      message.replyTo === null ? '' : quotePrefix(message.replyTo),
    ].join('');
    history.push({
      role: message.direction === 'inbound' ? 'user' : 'assistant',
      content: `${prefix}${renderMessageText(message.body, message.attachments, 2000)}`,
    });
  }
  for (const reaction of pending) history.push({ role: 'user', content: reactionLine(reaction) });
  return history;
}
