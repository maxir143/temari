import { csvSourceMapper, RetryableError } from '@temari/adapters';
import {
  accountFromSource,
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
import { log } from '@temari/core/telemetry';
import {
  createAssistantSubscribers,
  type AssistantSubscriberDeps,
} from './assistant/triggers.ts';
import { createCsvFileSubscribers } from './csv-files.ts';
import { createLaneSubscribers } from './lanes.ts';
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
  db,
  secretsKey,
  assistant,
  webhook,
  handlers,
}: {
  db: Db;
  secretsKey?: SecretKey;
  assistant?: Omit<AssistantSubscriberDeps, 'db'>;
  webhook?: WebhookSubscriberConfig;
  handlers?: Partial<Record<CommandName, Handler>>;
}): Partial<Record<EventType, Subscriber[]>> {
  const subscribers: Partial<Record<EventType, Subscriber[]>> = {
    'temari.account.created.v1': [
      async (envelope) => {
        log('info', envelope.type, { id: envelope.id, subject: envelope.subject });
      },
    ],
    'temari.inbound.received.v1': [
      async (envelope) => {
        const { inbound_record_id, source } =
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

        if (source !== 'csv') {
          await transform({ error: `no mapper for ${source}` });
          return;
        }

        let neutral: ReturnType<typeof csvSourceMapper>;
        try {
          neutral = csvSourceMapper(record.payload);
        } catch (error) {
          // The outbox retries with backoff; do not block a transient provider failure.
          if (error instanceof RetryableError) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          await transform({ error: reason.slice(0, 500) });
          return;
        }
        try {
          await transform(neutral as Record<string, unknown>);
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

  const laneSubscribers = createLaneSubscribers();
  for (const [type, laneHandlers] of Object.entries(laneSubscribers)) {
    const key = type as EventType;
    subscribers[key] = [...(subscribers[key] ?? []), ...laneHandlers];
  }

  subscribers[webhookDeliveryRequestedV1.type] = [
    createWebhookDelivery({ db, secretsKey, ...webhook }),
  ];
  return subscribers;
}
