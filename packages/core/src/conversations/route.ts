import type { ChannelRoute, ConversationMeta, MessageChannel } from '@temari/contracts';

/**
 * The route one channel reaches this lead on. A route is captured when the inbound
 * arrives and stored per channel: one session per lead must not send a mixed-channel
 * reply on the other channel's address.
 */
export function readChannelRoute(
  meta: ConversationMeta,
  channel: MessageChannel,
): ChannelRoute | null {
  if (channel === 'internal') return null;
  const stored = meta.transport?.[channel];
  if (!stored) return null;
  // Old shape: the stored value was the bare provider thread ref.
  return typeof stored === 'string'
    ? { address: null, transport_ref: stored }
    : stored;
}

/** Writes one channel's route, leaving the other channels' routes untouched. */
export function withChannelRoute(
  meta: ConversationMeta,
  channel: MessageChannel,
  route: ChannelRoute,
): ConversationMeta {
  if (channel === 'internal') return meta;
  return { ...meta, transport: { ...meta.transport, [channel]: route } };
}
