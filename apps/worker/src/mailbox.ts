import { randomUUID } from 'node:crypto';
import {
  GmailHistoryExpiredError,
  GmailInvalidGrantError,
  GmailRetryableError,
  GmailStatusError,
  OutlookCursorExpiredError,
  OutlookInvalidGrantError,
  OutlookRetryableError,
  decodeGmailBody,
  decodeOutlookBody,
  extractEmailAddress,
  fetchGmailHistory,
  fetchGmailMessage,
  fetchGmailProfile,
  fetchOutlookDelta,
  gmailHeader,
  refreshGmailToken,
  refreshOutlookToken,
  type GmailOAuthApp,
  type OutlookOAuthApp,
} from '@temari/adapters';
import type { CommandName, MailboxSource, MessageMeta } from '@temari/contracts';
import {
  readConnectionCredential,
  createConnectionCredential,
  executeCommand,
  findLeadIdByEmail,
  loadConnectionForSource,
  newId,
  type CommandContext,
  type Db,
  type Handler,
  type MailboxConnection,
  type SecretKey,
} from '@temari/core';

type GmailCredentials = {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
};

/** Both providers have one poller; the source decides which Graph/Gmail calls to make. */
export type LeasedMailbox = MailboxConnection & { source: MailboxSource };

export type MailboxConfig = {
  db: Db;
  secretsKey?: SecretKey;
  oauth?: GmailOAuthApp;
  microsoft?: OutlookOAuthApp;
  fetchImpl?: typeof fetch;
  /** Kept for existing callers: poll cadence is now driven by the outer loop. */
  minIntervalMs?: number;
  /** Tests can pin the owner; production uses one id per process. */
  owner?: string;
  log?: (line: string) => void;
  handlers?: Partial<Record<CommandName, Handler>>;
};

const REFRESH_MARGIN_MS = 60_000;
const PROCESS_OWNER = randomUUID();
const MAILBOX_SOURCES: MailboxSource[] = ['gmail', 'outlook'];

type Lease = {
  connection_id: string;
  account_id: string;
  source: MailboxSource;
  cursor: string | null;
};

export function isMailboxInvalidGrant(error: unknown): boolean {
  return error instanceof GmailInvalidGrantError || error instanceof OutlookInvalidGrantError;
}

export function isMailboxRetryable(error: unknown): boolean {
  return error instanceof GmailRetryableError || error instanceof OutlookRetryableError;
}

function parseCredentials(blob: string | null, key: SecretKey): GmailCredentials {
  if (!blob) throw new Error('mailbox connection has no credentials');
  const parsed: unknown = JSON.parse(readConnectionCredential(blob, key));
  if (!parsed || typeof parsed !== 'object'
    || typeof (parsed as { access_token?: unknown }).access_token !== 'string') {
    throw new Error('invalid mailbox credentials');
  }
  const { access_token, refresh_token, expires_at } = parsed as Record<string, unknown>;
  return {
    access_token: access_token as string,
    ...(typeof refresh_token === 'string' ? { refresh_token } : {}),
    ...(typeof expires_at === 'number' ? { expires_at } : {}),
  };
}

/** Shared by polling and sending: refresh before expiry and persist the rotated tokens. */
export async function accessTokenFor(input: {
  credentials: string | null;
  secretsKey: SecretKey;
  source?: MailboxSource;
  oauth?: GmailOAuthApp;
  microsoft?: OutlookOAuthApp;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<{ token: string; blob?: string }> {
  if (!input.secretsKey) throw new Error('mailbox poller is not configured');
  const source = input.source ?? 'gmail';
  const credentials = parseCredentials(input.credentials, input.secretsKey);
  const now = input.now ?? Date.now();
  if (!credentials.expires_at || credentials.expires_at - REFRESH_MARGIN_MS > now) {
    return { token: credentials.access_token };
  }
  if (!credentials.refresh_token) throw new Error('mailbox token refresh is not configured');

  const app = source === 'outlook' ? input.microsoft : input.oauth;
  if (!app) throw new Error(`${source} token refresh is not configured`);
  const tokens = source === 'outlook'
    ? await refreshOutlookToken(credentials.refresh_token, app, input.fetchImpl ?? fetch)
    : await refreshGmailToken(credentials.refresh_token, app, input.fetchImpl ?? fetch);
  const blob = createConnectionCredential(JSON.stringify({
    ...credentials,
    access_token: tokens.access_token,
    // Microsoft rotates it; Gmail may omit it, in which case the old one stays valid.
    refresh_token: tokens.refresh_token ?? credentials.refresh_token,
    expires_at: now + tokens.expires_in * 1000,
  }), input.secretsKey);
  return { token: tokens.access_token, blob };
}

export function createMailboxPoller(config: MailboxConfig) {
  const {
    db, secretsKey, oauth, microsoft, fetchImpl = fetch,
    owner = PROCESS_OWNER, log = console.log,
  } = config;

  function systemContext(): CommandContext {
    return {
      accountId: null,
      actor: { type: 'system', id: 'mailbox' },
      correlationId: newId(),
    };
  }

  function context(connection: LeasedMailbox): CommandContext {
    return {
      accountId: connection.accountId,
      actor: { type: 'integration', id: `${connection.source}_mailbox` },
      correlationId: newId(),
    };
  }

  /** One statement leases the next due mailbox; both providers share the lease. */
  async function lease(): Promise<LeasedMailbox | null> {
    const result = await executeCommand(
      db, 'connection.lease_mailbox', { owner, sources: MAILBOX_SOURCES }, systemContext(),
      config.handlers,
    ) as Lease | null;
    if (!result) return null;
    const loaded = await loadConnectionForSource(db, result.connection_id, result.source);
    if (!loaded) return null;
    return {
      connectionId: result.connection_id,
      accountId: result.account_id,
      source: result.source,
      externalRef: loaded.externalRef,
      credentials: loaded.credentials,
      cursor: result.cursor,
    };
  }

  async function release(connection: LeasedMailbox): Promise<void> {
    await executeCommand(db, 'connection.release_lease', {
      connection_id: connection.connectionId,
      owner,
    }, context(connection), config.handlers);
  }

  /** A lost lease or a moved cursor means this poll must not commit a cursor. */
  async function setCursor(
    connection: LeasedMailbox,
    cursor: string,
    expectedCursor: string | null,
  ): Promise<void> {
    const result = await executeCommand(db, 'connection.set_cursor', {
      connection_id: connection.connectionId,
      owner,
      expected_cursor: expectedCursor,
      cursor,
    }, context(connection), config.handlers) as { updated: boolean };
    if (!result.updated) log(JSON.stringify({ event: 'mailbox_lease_lost' }));
  }

  async function receive(input: {
    connection: LeasedMailbox;
    sender: string;
    body: string;
    providerMessageId: string;
    receivedAt: string;
    meta: MessageMeta;
  }): Promise<void> {
    const { connection } = input;
    // Privacy rule: only a known lead contact may become a message. Everything else
    // in the inbox is skipped and never stored or logged.
    if (!(await findLeadIdByEmail(db, connection.accountId, input.sender))) return;
    await executeCommand(db, 'message.receive', {
      connection_id: connection.connectionId,
      channel: 'email',
      from: input.sender,
      body: input.body,
      provider_message_id: input.providerMessageId,
      received_at: input.receivedAt,
      meta: input.meta,
    }, context(connection), config.handlers);
  }

  async function pollGmail(
    connection: LeasedMailbox,
    accessToken: string,
    cursor: string | null,
    now: number,
  ): Promise<void> {
    if (!cursor) {
      const profile = await fetchGmailProfile(accessToken, fetchImpl);
      await setCursor(connection, profile.historyId, cursor);
      return;
    }

    let history;
    try {
      history = await fetchGmailHistory(accessToken, cursor, fetchImpl);
    } catch (error) {
      if (!(error instanceof GmailHistoryExpiredError)) throw error;
      // Messages in the gap are skipped. shortcut: backfill with messages.list
      // q=newer_than:Nd if users report gaps after a cursor reset.
      const profile = await fetchGmailProfile(accessToken, fetchImpl);
      await setCursor(connection, profile.historyId, cursor);
      log(JSON.stringify({ event: 'gmail_cursor_reset' }));
      return;
    }

    for (const messageId of history.messageIds) {
      let message;
      try {
        message = await fetchGmailMessage(messageId, accessToken, fetchImpl);
      } catch (error) {
        // History can list a message deleted before we fetched it. Skip it; the
        // rest of the batch is still ingested and the cursor advances.
        if (error instanceof GmailStatusError && error.status === 404) continue;
        throw error;
      }
      const headers = message.payload.headers;
      const sender = extractEmailAddress(gmailHeader(headers, 'From'));
      if (!sender) continue;
      const timestamp = Number(message.internalDate);
      const receivedAt = Number.isFinite(timestamp) && timestamp > 0
        ? new Date(timestamp).toISOString()
        : new Date(now).toISOString();
      const meta: MessageMeta = {};
      const subject = gmailHeader(headers, 'Subject');
      const messageIdHeader = gmailHeader(headers, 'Message-ID');
      if (subject) meta.subject = subject;
      if (messageIdHeader) meta.message_id_header = messageIdHeader;
      if (message.threadId) meta.thread_id = message.threadId;

      await receive({
        connection, sender, body: decodeGmailBody(message),
        providerMessageId: message.id, receivedAt, meta,
      });
    }
    await setCursor(connection, history.historyId, cursor);
  }

  async function pollOutlook(
    connection: LeasedMailbox,
    accessToken: string,
    cursor: string | null,
    now: number,
  ): Promise<void> {
    const since = cursor ?? new Date(now).toISOString();
    let delta;
    try {
      delta = await fetchOutlookDelta(accessToken, since, fetchImpl);
    } catch (error) {
      if (!(error instanceof OutlookCursorExpiredError)) throw error;
      // A fresh filtered sync starts now; messages in the gap are skipped.
      await setCursor(connection, new Date(now).toISOString(), cursor);
      log(JSON.stringify({ event: 'outlook_cursor_reset' }));
      return;
    }

    for (const message of delta.messages) {
      const sender = message.from?.emailAddress?.address?.trim().toLowerCase();
      if (!sender) continue;
      const timestamp = message.receivedDateTime ? Date.parse(message.receivedDateTime) : NaN;
      const receivedAt = Number.isFinite(timestamp)
        ? new Date(timestamp).toISOString()
        : new Date(now).toISOString();
      const meta: MessageMeta = {};
      if (message.subject) meta.subject = message.subject;
      if (message.internetMessageId) meta.message_id_header = message.internetMessageId;
      if (message.conversationId) meta.thread_id = message.conversationId;
      meta.graph_message_id = message.id;

      await receive({
        connection, sender, body: decodeOutlookBody(message),
        providerMessageId: message.id, receivedAt, meta,
      });
    }
    await setCursor(connection, delta.deltaLink, cursor);
  }

  async function pollConnection(connection: LeasedMailbox, now: number): Promise<void> {
    if (!secretsKey) throw new Error('mailbox poller is not configured');
    const access = await accessTokenFor({
      credentials: connection.credentials,
      secretsKey,
      source: connection.source,
      oauth,
      microsoft,
      fetchImpl,
      now,
    });
    if (access.blob) {
      if (!connection.externalRef) throw new Error('mailbox has no address');
      // No status here: a refresh must never revive a disabled mailbox.
      await executeCommand(db, 'connection.link_email', {
        source: connection.source,
        email: connection.externalRef,
        credentials: access.blob,
        ...(connection.cursor ? { cursor: connection.cursor } : {}),
      }, context(connection), config.handlers);
    }

    if (connection.source === 'outlook') {
      await pollOutlook(connection, access.token, connection.cursor, now);
    } else {
      await pollGmail(connection, access.token, connection.cursor, now);
    }
  }

  return {
    /** Lease every due mailbox of both providers, poll each once, then release every lease. */
    async pollOnce(now: number = Date.now()): Promise<number> {
      const leased: LeasedMailbox[] = [];
      try {
        for (;;) {
          const connection = await lease();
          if (!connection) break;
          leased.push(connection);
        }
        for (const connection of leased) {
          try {
            await pollConnection(connection, now);
          } catch (error) {
            if (isMailboxInvalidGrant(error)) {
              await executeCommand(db, 'connection.disable', {
                connection_id: connection.connectionId,
              }, context(connection), config.handlers);
              continue;
            }
            // Retryable and unexpected failures keep the cursor and the credentials:
            // the next loop tries this mailbox again.
            log(JSON.stringify({ event: `${connection.source}_poll_failed` }));
          }
        }
        return leased.length;
      } finally {
        for (const connection of leased) {
          try {
            await release(connection);
          } catch {
            log(JSON.stringify({ event: 'mailbox_release_failed' }));
          }
        }
      }
    },
  };
}
