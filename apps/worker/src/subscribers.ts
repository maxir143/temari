import { RetryableError } from '@temari/adapters';
import {
  accountFromSource,
  authOtpRequestedV1,
  events,
  inboundReceivedV1,
  inboundTransformedV1,
  isInternalEvent,
  webhookDeliveryRequestedV1,
  type CommandName,
  type EventEnvelope,
  type EventType,
} from '@temari/contracts';
import {
  CommandError,
  executeCommand,
  loadInboundRecord,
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
  secretsKey,
  assistant,
  webhook,
  handlers,
}: {
  mailer: Mailer;
  db: Db;
  mappers: Mappers;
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
        const variant = 'lead' in neutral || 'property' in neutral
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
