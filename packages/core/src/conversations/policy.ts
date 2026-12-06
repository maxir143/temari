import type { Actor, MessageChannel } from '@temari/contracts';
import type { Stage } from '../leads/stage.ts';

const OPT_OUT_PATTERN = /^(?:darme de baja|baja|alto|stop|cancelar|unsubscribe)(?![\p{L}\p{N}])/u;

const WINDOW_MS = 24 * 60 * 60 * 1000;

type AssistantState = 'active' | 'paused' | 'handoff' | 'opted_out';

export type CanSendInput = {
  channel: MessageChannel;
  actor: Actor;
  assistantState: AssistantState;
  leadStage: Stage;
  optOutRequestedAt: Date | null;
  lastInboundAt: Date | null;
  templateKey?: string | null;
  // Reserved simulated contacts are operator-driven, so no provider window applies.
  windowExempt?: boolean;
  now: Date;
};

export type CanSendResult =
  | { ok: true }
  | { ok: false; reason: 'opted_out' | 'lead_trashed' | 'opt_out_pending' | 'assistant_paused' | 'template_required' };

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function detectOptOutIntent(text: string): boolean {
  return OPT_OUT_PATTERN.test(fold(text));
}

/** The 24h customer-service window starts at the last inbound message. */
export function inWindow(lastInboundAt: Date | null, now: Date): boolean {
  if (!lastInboundAt) return false;
  const elapsed = now.getTime() - lastInboundAt.getTime();
  return elapsed >= 0 && elapsed < WINDOW_MS;
}

export function canSend(input: CanSendInput): CanSendResult {
  const automated = input.actor.type === 'assistant';

  if (input.assistantState === 'opted_out') return { ok: false, reason: 'opted_out' };
  if (automated && input.leadStage === 'trash') return { ok: false, reason: 'lead_trashed' };
  if (automated && input.optOutRequestedAt) return { ok: false, reason: 'opt_out_pending' };
  if (automated && (input.assistantState === 'handoff' || input.assistantState === 'paused')) {
    return { ok: false, reason: 'assistant_paused' };
  }
  if (
    input.channel === 'whatsapp' &&
    !input.windowExempt &&
    !inWindow(input.lastInboundAt, input.now) &&
    !input.templateKey
  ) {
    return { ok: false, reason: 'template_required' };
  }
  return { ok: true };
}
