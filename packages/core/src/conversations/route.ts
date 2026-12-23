import {
  channelRouteKey,
  type ChannelRoute,
  type ConversationMeta,
  type MessageChannel,
  type MessageService,
} from '@temari/contracts';

/** Chat without a service is Temari's own conversation: it needs no address or transport_ref. */
export function isOwnedPair(channel: MessageChannel, service?: MessageService | null): boolean {
  return channel === 'chat' && (service === null || service === undefined);
}

/**
 * The route one channel + service pair reaches this lead on. A route is captured
 * when the inbound arrives and stored per pair: one session per lead must not send
 * a mixed-channel reply on the other pair's address.
 */
export function readChannelRoute(
  meta: ConversationMeta,
  channel: MessageChannel,
  service?: MessageService | null,
): ChannelRoute | null {
  return meta.transport?.[channelRouteKey(channel, service)] ?? null;
}

/** Writes one pair's route, leaving the other pairs' routes untouched. */
export function withChannelRoute(
  meta: ConversationMeta,
  channel: MessageChannel,
  service: MessageService | null | undefined,
  route: ChannelRoute,
): ConversationMeta {
  return { ...meta, transport: { ...meta.transport, [channelRouteKey(channel, service)]: route } };
}
