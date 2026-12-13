import { RetryableError, type ChannelSenders, type MessageChannel } from '@temari/adapters';
import {
  accountFromSource,
  authOtpRequestedV1,
  events,
  inboundReceivedV1,
  inboundTransformedV1,
  isInternalEvent,
  messageOutboundRequestedV1,
  webhookDeliveryRequestedV1,
  type CommandName,
  type EventEnvelope,
  type EventType,
} from '@temari/contracts';
import {
  claimOutboundDelivery,
  CommandError,
  executeCommand,
  loadInboundRecord,
  loadOutboundDelivery,
  releaseOutboundClaim,
  type CommandContext,
  type Db,
  type Handler,
  type SecretKey,
} from '@temari/core';
import {
  createAssistantSubscribers,
  type AssistantSubscriberDeps,
} from './assistant/triggers.ts';
import type { Mailer } from './email.ts';
import { createCsvFileSubscribers } from './csv-files.ts';
import { createLaneSubscribers } from './lanes.ts';
import type { Mapper, Mappers } from './mappers.ts';
import {
  createWebhookDelivery,
  createWebhookFanout,
  type WebhookLookup,
} from './webhooks.ts';

export type Subscriber = (envelope: EventEnvelope) => Promise<void>;

export type WebhookSubscriberConfig = {
  allowPrivate?: boolean;
  lookup?: WebhookLookup;
  now?: () => number;
  fetchImpl?: typeof fetch;
};

export function createSubscribers({
  mailer,
  db,
  mappers,
  senders,
  secretsKey,
  assistant,
  webhook,
  handlers,
}: {
  mailer: Mailer;
  db: Db;
  mappers: Mappers;
  senders?: ChannelSenders;
  secretsKey?: SecretKey;
  assistant?: Omit<AssistantSubscriberDeps, 'db'>;
  webhook?: WebhookSubscriberConfig;
  handlers?: Partial<Record<CommandName, Handler>>;
}): Partial<Record<EventType, Subscriber[]>> {
  const subscribers: Partial<Record<EventType, Subscriber[]>> = {
    'temari.account.created.v1': [
      async (envelope) => {
        console.log(
          JSON.stringify({ event: envelope.type, id: envelope.id, subject: envelope.subject }),
        );
      },
    ],
    'temari.auth.otp_requested.v1': [
      async (envelope) => {
        const { email, code, expires_at } = authOtpRequestedV1.data.parse(envelope.data);
        await mailer.send({
          to: email,
          subject: 'Tu código de Temari / Your Temari code',
          text: `Tu código de Temari / Your Temari code: ${code}\nVence / Expires at: ${expires_at}`,
          idempotencyKey: envelope.id,
        });
      },
    ],
    'temari.inbound.received.v1': [
      async (envelope) => {
        const { inbound_record_id, connection_id, source } =
          inboundReceivedV1.data.parse(envelope.data);
        const accountId = accountFromSource(envelope.source);
        if (!accountId) throw new Error('inbound event has no account');

        const record = await loadInboundRecord(db, accountId, inbound_record_id);
        if (!record) throw new Error('inbound record not found');
        if (record.status !== 'received') return;

        const ctx: CommandContext = {
          accountId,
          actor: { type: 'system', id: 'worker' },
          correlationId: envelope.id,
        };
        const transform = (input: Record<string, unknown>) =>
          executeCommand(db, 'inbound.transform', { inbound_record_id, ...input }, ctx, handlers);

        const mapper = mappers[source];
        if (!mapper) {
          await transform({ error: `no mapper for ${source}` });
          return;
        }

        let neutral: Awaited<ReturnType<Mapper>>;
        try {
          neutral = await mapper(record.payload, { id: connection_id, accountId });
        } catch (error) {
          // The outbox retries with backoff; do not block a transient provider failure.
          if (error instanceof RetryableError) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          await transform({ error: reason.slice(0, 500) });
          return;
        }
        const variant = 'lead' in neutral || 'property' in neutral || 'message' in neutral
          ? neutral
          : { lead: neutral };
        try {
          await transform(variant as Record<string, unknown>);
        } catch (error) {
          if (error instanceof CommandError && error.code === 'invalid_input') {
            await transform({ error: error.message.slice(0, 500) });
            return;
          }
          throw error;
        }
      },
    ],
    'temari.message.outbound_requested.v1': [
      async (envelope) => {
        const { message_id, channel, connection_id, address, transport_ref } =
          messageOutboundRequestedV1.data.parse(envelope.data);
        const accountId = accountFromSource(envelope.source);
        if (!accountId) throw new Error('outbound event has no account');

        // The claim is the only gate: an opt-out committed after the reply queued
        // cancels the send here instead of losing a race with the provider call.
        const claim = await claimOutboundDelivery(db, accountId, message_id);
        const ctx: CommandContext = {
          accountId,
          actor: { type: 'system', id: 'worker' },
          correlationId: envelope.id,
        };
        // A pending opt-out has not failed the message yet: record it, or the row
        // would sit queued until the lead resolves a request nobody can see.
        if (claim === 'opted_out') {
          await executeCommand(db, 'message.delivery', {
            message_id,
            status: 'failed',
            error: 'lead opted out',
          }, ctx, handlers);
          return;
        }
        if (claim !== 'claimed') return;

        // Only the pre-send load releases the claim: nothing has reached the provider yet.
        // A sender failure below stays unreleased on purpose: the provider may have accepted it.
        let delivery: Awaited<ReturnType<typeof loadOutboundDelivery>>;
        try {
          delivery = await loadOutboundDelivery(db, accountId, message_id);
        } catch (error) {
          // A release failure must not mask the load error the outbox retries on.
          try {
            await releaseOutboundClaim(db, accountId, message_id);
          } catch (releaseError) {
            console.error(
              JSON.stringify({ event: 'outbound.release_failed', message_id, error: String(releaseError) }),
            );
          }
          throw error;
        }
        if (!delivery) {
          // Hand the claim back and let the outbox retry: returning done would scrub
          // the event and strand the message in `queued` with nothing left to dispatch it.
          await releaseOutboundClaim(db, accountId, message_id);
          throw new Error('outbound message not found');
        }
        // The route was captured when the reply queued: a later inbound on another
        // channel must not move this send onto that channel's connection or address.
        const conversation = {
          id: delivery.conversation.id,
          channel,
          leadAddress: address ?? null,
          connectionId: connection_id,
          transportRef: transport_ref ?? null,
        };
        const sender = senders?.[channel as MessageChannel];
        if (!sender) {
          await executeCommand(db, 'message.delivery', {
            message_id,
            status: 'failed',
            error: `no sender for ${channel}`,
          }, ctx, handlers);
          return;
        }

        let transportMessageId: string;
        try {
          ({ transportMessageId } = await sender.send(conversation, delivery.message));
        } catch (error) {
          // A transient provider failure retries the lane; anything else fails the message now.
          if (error instanceof RetryableError) {
            await releaseOutboundClaim(db, accountId, message_id);
            throw error;
          }
          // An empty reason would hide `message.delivery`'s own fallback.
          const reason = (error instanceof Error ? error.message : String(error)).trim();
          await executeCommand(db, 'message.delivery', {
            message_id,
            status: 'failed',
            ...(reason ? { error: reason.slice(0, 500) } : {}),
          }, ctx, handlers);
          return;
        }

        await executeCommand(db, 'message.delivery', {
          message_id,
          status: 'sent',
          transport_message_id: transportMessageId,
        }, ctx, handlers);
      },
    ],
    'temari.inbound.transformed.v1': [
      async (envelope) => {
        const { inbound_record_id } = inboundTransformedV1.data.parse(envelope.data);
        const accountId = accountFromSource(envelope.source);
        if (!accountId) throw new Error('inbound event has no account');

        const record = await loadInboundRecord(db, accountId, inbound_record_id);
        if (!record || record.status !== 'transformed') return;

        await executeCommand(db, 'inbound.load', { inbound_record_id }, {
          accountId,
          actor: { type: 'system', id: 'worker' },
          correlationId: envelope.id,
        }, handlers);
      },
    ],
  };

  // Fan-out is first: an unrelated failing subscriber cannot delay webhooks.
  const fanout = createWebhookFanout(db, handlers);
  for (const type of Object.keys(events) as EventType[]) {
    if (isInternalEvent(type)) continue;
    subscribers[type] = [fanout, ...(subscribers[type] ?? [])];
  }

  if (assistant) {
    const extra = createAssistantSubscribers({ ...assistant, db, handlers });
    for (const [type, handlers] of Object.entries(extra)) {
      const key = type as EventType;
      subscribers[key] = [...(subscribers[key] ?? []), ...handlers];
    }
  }

  const csvFiles = createCsvFileSubscribers({ db, handlers });
  for (const [type, handlers] of Object.entries(csvFiles)) {
    const key = type as EventType;
    subscribers[key] = [...(subscribers[key] ?? []), ...handlers];
  }

  if (mailer) {
    const extra = createLaneSubscribers({ db, mailer });
    for (const [type, handlers] of Object.entries(extra)) {
      const key = type as EventType;
      subscribers[key] = [...(subscribers[key] ?? []), ...handlers];
    }
  }

  subscribers[webhookDeliveryRequestedV1.type] = [
    createWebhookDelivery({ db, secretsKey, ...webhook }),
  ];
  return subscribers;
}
