import {
  accountFromSource,
  messageOutboundRequestedV1,
  type CommandName,
  type EventEnvelope,
} from '@temari/contracts';
import {
  executeCommand,
  isConnectionInactive,
  loadOutboundMessage,
  type CommandContext,
  type Db,
  type Handler,
} from '@temari/core';

export type OutboundRequested = ReturnType<typeof messageOutboundRequestedV1.data.parse>;
export type OutboundRecord = NonNullable<Awaited<ReturnType<typeof loadOutboundMessage>>>;

/** Commands a provider may run around its send. The common dispatch/status path stays here. */
export type OutboundOps = {
  fail(error: string): Promise<void>;
  requeue(): Promise<void>;
  disableConnection(): Promise<void>;
};

export type OutboundSendInput<TConnection> = {
  event: OutboundRequested;
  accountId: string;
  connection: TConnection;
  record: OutboundRecord;
  ctx: CommandContext;
  ops: OutboundOps;
};

export type OutboundProvider<TConnection> = {
  accepts?(event: OutboundRequested): boolean;
  /** Connection sources this provider serves: a disabled one of these fails its queued message. */
  sources: string[];
  loadConnection(db: Db, event: OutboundRequested, accountId: string): Promise<TConnection | null>;
  connectionId(connection: TConnection): string;
  assertConfigured?(): void;
  /**
   * Provider message id; 'failed' when the provider recorded the failure; 'unknown' when the
   * provider may have accepted the send and the row stays in sending.
   */
  send(input: OutboundSendInput<TConnection>): Promise<string | undefined | 'failed' | 'unknown'>;
};

/** The provider may have accepted the send: the event is acked, but the lane must not count it as success. */
export class OutcomeUnknown extends Error {
  constructor() {
    super('outbound outcome unknown');
  }
}

export type OutboundSender = (envelope: EventEnvelope) => Promise<void>;

/**
 * One outbound pipeline: parse, tenant scope, connection lookup, at-most-once
 * dispatch, then provider send and status. Providers only own vendor calls and
 * their error vocabulary.
 */
export function createOutboundSender<TConnection>(config: {
  db: Db;
  provider: OutboundProvider<TConnection>;
  handlers?: Partial<Record<CommandName, Handler>>;
}): OutboundSender {
  const { db, provider, handlers } = config;

  async function failDisabled(accountId: string, event: OutboundRequested, correlationId: string) {
    const record = await loadOutboundMessage(
      db, accountId, event.message_id, event.conversation_id,
    );
    if (record?.message.direction !== 'outbound' || record.message.status !== 'queued') return;
    await executeCommand(db, 'message.status', {
      message_id: record.message.id,
      status: 'failed',
      error: 'connection_disabled',
      expected_from: 'queued',
    }, {
      accountId,
      actor: { type: 'integration', id: event.connection_id },
      correlationId,
    }, handlers);
  }

  return async (envelope) => {
    const event = messageOutboundRequestedV1.data.parse(envelope.data);
    if (provider.accepts && !provider.accepts(event)) return;
    const accountId = accountFromSource(envelope.source);
    if (!accountId) throw new Error('outbound event has no account');

    const connection = await provider.loadConnection(db, event, accountId);
    if (!connection) {
      // Only a known provider source: a connection of another provider is not ours to fail.
      if (await isConnectionInactive(db, event.connection_id, accountId, provider.sources)) {
        await failDisabled(accountId, event, envelope.id);
      }
      return;
    }
    provider.assertConfigured?.();

    const record = await loadOutboundMessage(
      db, accountId, event.message_id, event.conversation_id,
    );
    if (!record) throw new Error('outbound message not found');
    const { message } = record;
    if (message.direction !== 'outbound') return;

    const ctx: CommandContext = {
      accountId,
      actor: { type: 'integration', id: provider.connectionId(connection) },
      correlationId: envelope.id,
    };
    // at-most-once: a crash after the provider call leaves the row in sending; never resend
    const { claimed } = await executeCommand(
      db, 'message.dispatch', { message_id: message.id }, ctx, handlers,
    ) as { claimed: boolean };
    if (!claimed) return;

    const ops: OutboundOps = {
      fail: async (error) => {
        await executeCommand(db, 'message.status', {
          message_id: message.id,
          status: 'failed',
          error,
        }, ctx, handlers);
      },
      requeue: async () => {
        await executeCommand(db, 'message.requeue', { message_id: message.id }, ctx, handlers);
      },
      disableConnection: async () => {
        await executeCommand(db, 'connection.disable', {
          connection_id: provider.connectionId(connection),
        }, ctx, handlers);
      },
    };

    const providerMessageId = await provider.send({
      event, accountId, connection, record, ctx, ops,
    });
    if (providerMessageId === 'unknown') throw new OutcomeUnknown();
    if (providerMessageId === 'failed') return;
    await executeCommand(db, 'message.status', {
      message_id: message.id,
      status: 'sent',
      ...(providerMessageId ? { provider_message_id: providerMessageId } : {}),
    }, ctx, handlers);
  };
}
