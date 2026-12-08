import { createHash, randomUUID } from 'node:crypto';
import {
  EASYBROKER_PROD, EASYBROKER_STAGING, EasyBrokerAuthError, EasyBrokerClient, EasyBrokerError,
  EasyBrokerRetryableError,
  type EasyBrokerPage,
} from '@temari/adapters';
import type { CommandName } from '@temari/contracts';
import { z } from 'zod';
import {
  executeCommand,
  loadConnectionForSource,
  newId,
  readConnectionCredential,
  type CommandContext,
  type Db,
  type Handler,
  type SecretKey,
} from '@temari/core';

type Stream = 'properties' | 'statuses' | 'contacts' | 'contact_requests';
type StreamState = {
  since?: string;
  scanSince?: string;
  page?: string;
  completed?: string;
  // Kept in the committed watermark so a failed stream stays visible in the panel.
  last_error?: string;
  last_error_at?: string;
};
type Watermark = Partial<Record<Stream, StreamState>>;

export type EasyBrokerPollerConfig = {
  db: Db;
  secretsKey: SecretKey;
  fetchImpl?: typeof fetch;
  handlers?: Partial<Record<CommandName, Handler>>;
  log?: (line: string) => void;
  /** Defaults to one hour. A successful poll keeps the lease until it is due again. */
  leaseSeconds?: number;
  /** Replay window; dedupe absorbs the repeated rows. */
  overlapMs?: number;
};

type Lease = {
  connection_id: string;
  account_id: string;
  cursor: string | null;
  owner: string;
};

const SOURCE = 'easybroker';
const STREAMS: Stream[] = ['properties', 'statuses', 'contacts', 'contact_requests'];
const RESOURCES: Record<Stream, 'properties' | 'listing_statuses' | 'contacts' | 'contact_requests'> = {
  properties: 'properties',
  statuses: 'listing_statuses',
  contacts: 'contacts',
  contact_requests: 'contact_requests',
};
const MAX_PAGES_PER_POLL = 200;
const credentialsSchema = z.object({
  api_key: z.string().min(1),
  base_url: z.enum([EASYBROKER_PROD, EASYBROKER_STAGING]).optional(),
});

function parseCursor(raw: string | null): Watermark {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Watermark = {};
    for (const stream of STREAMS) {
      const value = (parsed as Record<string, unknown>)[stream];
      if (typeof value === 'string') result[stream] = { since: value };
      else if (isRecord(value)) {
        result[stream] = {
          ...(typeof value.since === 'string' ? { since: value.since } : {}),
          ...(typeof value.page === 'string' ? { page: value.page } : {}),
          ...(typeof value.scanSince === 'string' ? { scanSince: value.scanSince } : {}),
          ...(typeof value.completed === 'string' ? { completed: value.completed } : {}),
          ...(typeof value.last_error === 'string' ? { last_error: value.last_error } : {}),
          ...(typeof value.last_error_at === 'string' ? { last_error_at: value.last_error_at } : {}),
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEasyBrokerEnvelope(payload: unknown): boolean {
  return typeof payload === 'object' && payload !== null
    && 'kind' in payload && typeof (payload as { kind?: unknown }).kind === 'string';
}

/** Cursor storage is bounded: drop resumable links before dropping data. */
function slimCursor(cursor: Watermark): Watermark {
  const result: Watermark = {};
  for (const stream of STREAMS) {
    const state = cursor[stream];
    if (!state) continue;
    // An unfinished scan resumes from its own start, not from `completed`: promoting the
    // completion boundary while pages are pending would skip every unprocessed row.
    const since = state.page ? state.scanSince : state.since ?? state.completed;
    if (!since) continue;
    result[stream] = {
      since,
      ...(typeof state.last_error === 'string' ? { last_error: state.last_error } : {}),
      ...(typeof state.last_error_at === 'string' ? { last_error_at: state.last_error_at } : {}),
    };
  }
  return result;
}

/** Order-independent shape for hashing: the same row must yield the same key. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) result[key] = canonical(value[key]);
    return result;
  }
  return value;
}

/**
 * Only a detail the vendor will never serve again may be skipped as blocked: its payload is
 * not a mappable envelope, so replaying it can only block again. A transient failure instead
 * fails the stream, whose watermark then holds and retries the row on the next poll.
 */
function isPermanentRowError(error: unknown): boolean {
  return error instanceof EasyBrokerError && !(error instanceof EasyBrokerRetryableError);
}

/** The scan filter stays fixed; only its completion boundary advances the next scan. */
function nextState(page: EasyBrokerPage, state: StreamState, completed: string): StreamState {
  const scanSince = state.page ? state.scanSince : state.since;
  const boundary = state.completed ?? completed;
  return page.nextUrl
    ? {
      page: page.nextUrl,
      ...(scanSince ? { scanSince } : {}),
      completed: boundary,
    }
    : { since: boundary };
}

export function createEasyBrokerPoller(config: EasyBrokerPollerConfig) {
  const {
    db, secretsKey, fetchImpl = fetch, log = console.log,
    leaseSeconds = 3600, overlapMs = 5 * 60_000,
  } = config;

  function systemContext(): CommandContext {
    return {
      accountId: null,
      actor: { type: 'system', id: 'easybroker_poller' },
      correlationId: newId(),
    };
  }

  function context(connectionId: string, accountId: string): CommandContext {
    return {
      accountId,
      actor: { type: 'integration', id: SOURCE },
      correlationId: newId(),
    };
  }

  async function lease(): Promise<Lease | null> {
    // One owner per acquisition: two concurrent polls cannot commit into each other's lease.
    const pollOwner = randomUUID();
    const result = await executeCommand(db, 'connection.lease_mailbox', {
      owner: pollOwner, sources: [SOURCE], lease_seconds: leaseSeconds,
    }, systemContext(), config.handlers) as Omit<Lease, 'owner'> | null;
    return result ? { ...result, owner: pollOwner } : null;
  }

  async function disable(connection: Lease, credentials: string): Promise<void> {
    // A relink can happen mid-poll: only the credential that saw the 401 may be disabled.
    await executeCommand(db, 'connection.disable', {
      connection_id: connection.connection_id,
      expected_credentials: credentials,
    }, context(connection.connection_id, connection.account_id), config.handlers);
  }

  async function commitCursor(
    connection: Lease,
    expected: string | null,
    next: Watermark,
  ): Promise<string> {
    const cursor = JSON.stringify(next).length > 2000
      ? JSON.stringify(slimCursor(next))
      : JSON.stringify(next);
    const result = await executeCommand(db, 'connection.set_cursor', {
      connection_id: connection.connection_id,
      owner: connection.owner,
      expected_cursor: expected,
      cursor,
    }, context(connection.connection_id, connection.account_id), config.handlers) as { updated: boolean };
    if (!result.updated) throw new Error('easybroker lease lost');
    return cursor;
  }

  async function accept(
    connection: Lease, payload: unknown, dedupKey?: string,
  ): Promise<void> {
    if (!isEasyBrokerEnvelope(payload)) throw new Error('easybroker invalid inbound payload');
    await executeCommand(db, 'inbound.accept', {
      connection_id: connection.connection_id,
      payload,
      ...(dedupKey ? { dedup_key: dedupKey } : {}),
    }, context(connection.connection_id, connection.account_id), config.handlers);
  }

  /** Never log the row payload or key: an id and a short reason are enough to triage. */
  async function rowSkipped(
    connection: Lease, stream: Stream, row: unknown, reason: string, invalidRow = false,
  ): Promise<void> {
    const trimmed = reason.slice(0, 200);
    log(JSON.stringify({
      event: 'easybroker.row_skipped',
      stream,
      row_id: rowId(row),
      reason: trimmed,
    }));
    // A skip that cannot be stored fails the stream: advancing would drop the row silently.
    await executeCommand(db, 'inbound.skip', {
      connection_id: connection.connection_id,
      dedup_key: skipKey(stream, row),
      reason: trimmed,
      payload: invalidRow ? row : { kind: stream, row },
    }, context(connection.connection_id, connection.account_id), config.handlers);
  }

  /** Stable per row: re-polling the same bad row updates one record instead of adding more. */
  function skipKey(stream: Stream, row: unknown): string {
    const id = rowId(row);
    const tail = id ?? createHash('sha256').update(JSON.stringify(canonical(row)) ?? '').digest('hex');
    return `easybroker:skip:${stream}:${tail}`.slice(0, 200);
  }

  function rowId(row: unknown): string | null {
    if (!isRecord(row)) return null;
    const value = row.public_id ?? row.id;
    return typeof value === 'string' || Number.isFinite(value) ? String(value) : null;
  }

  async function syncProperties(
    client: EasyBrokerClient, connection: Lease, state: StreamState,
  ): Promise<EasyBrokerPage> {
    const page = await client.page('properties', {
      'search[updated_after]': state.scanSince, limit: 50,
    }, state.page);
    for (const row of page.rows) {
      if (!isRecord(row) || typeof row.public_id !== 'string') {
        await rowSkipped(connection, 'properties', row, 'invalid_row', true);
        continue;
      }
      try {
        const property = await client.getProperty(row.public_id);
        // Status arrives from its own stream; a detail-only row must not change lifecycle.
        await accept(connection, { kind: 'property', property, listing_status: null });
      } catch (error) {
        if (error instanceof EasyBrokerAuthError) throw error;
        if (!isPermanentRowError(error)) throw error;
        await rowSkipped(connection, 'properties', row, message(error));
      }
    }
    return page;
  }

  async function syncStatuses(
    client: EasyBrokerClient, connection: Lease, state: StreamState,
  ): Promise<EasyBrokerPage> {
    const page = await client.page('listing_statuses', {
      'search[updated_after]': state.scanSince, limit: 50,
    }, state.page);
    for (const row of page.rows) {
      if (!isRecord(row) || typeof row.public_id !== 'string'
        || typeof row.status !== 'string' || typeof row.updated_at !== 'string') {
        await rowSkipped(connection, 'statuses', row, 'invalid_row', true);
        continue;
      }
      try {
        const property = await client.getProperty(row.public_id);
        await accept(connection, {
          kind: 'property',
          property,
          listing_status: { status: row.status, updated_at: row.updated_at },
        });
      } catch (error) {
        if (error instanceof EasyBrokerAuthError) throw error;
        if (!isPermanentRowError(error)) throw error;
        await rowSkipped(connection, 'statuses', row, message(error));
      }
    }
    return page;
  }

  async function syncContacts(
    client: EasyBrokerClient, connection: Lease, state: StreamState,
  ): Promise<EasyBrokerPage> {
    const page = await client.page('contacts', {
      'search[updated_after]': state.scanSince, limit: 50,
    }, state.page);
    for (const row of page.rows) {
      if (!isRecord(row)
        || (!Number.isInteger(row.id) && typeof row.id !== 'string')) {
        await rowSkipped(connection, 'contacts', row, 'invalid_row', true);
        continue;
      }
      try {
        const contact = await client.getContact(row.id as number | string);
        await accept(connection, { kind: 'contact', contact });
      } catch (error) {
        if (error instanceof EasyBrokerAuthError) throw error;
        if (!isPermanentRowError(error)) throw error;
        await rowSkipped(connection, 'contacts', row, message(error));
      }
    }
    return page;
  }

  async function syncContactRequests(
    client: EasyBrokerClient, connection: Lease, state: StreamState,
  ): Promise<EasyBrokerPage> {
    const page = await client.page('contact_requests', {
      happened_after: state.scanSince, limit: 50,
    }, state.page);
    const contacts = new Map<string, unknown>();
    for (const row of page.rows) {
      if (!isRecord(row) || row.id === undefined || row.id === null
        || `easybroker:contact_request:${String(row.id)}`.length > 200) {
        await rowSkipped(connection, 'contact_requests', row, 'invalid_row', true);
        continue;
      }
      try {
        let contact: unknown = null;
        const contactId = row.contact_id;
        if (typeof contactId === 'string' || typeof contactId === 'number') {
          const key = String(contactId);
          if (!contacts.has(key)) contacts.set(key, await client.getContact(contactId));
          contact = contacts.get(key) ?? null;
        }
        // Stable request identity: a later contact edit must not create a second inquiry.
        await accept(
          connection, { kind: 'contact_request', request: row, contact },
          `easybroker:contact_request:${String(row.id)}`,
        );
      } catch (error) {
        if (error instanceof EasyBrokerAuthError) throw error;
        if (!isPermanentRowError(error)) throw error;
        await rowSkipped(connection, 'contact_requests', row, message(error));
      }
    }
    return page;
  }

  async function pollOnce(now = Date.now()): Promise<boolean> {
    const connection = await lease();
    if (!connection) return false;

    const loaded = await loadConnectionForSource(db, connection.connection_id, SOURCE);
    let credentials: string;
    let stored: z.infer<typeof credentialsSchema>;
    try {
      if (!loaded?.credentials) throw new Error('missing credentials');
      credentials = loaded.credentials;
      stored = credentialsSchema.parse(JSON.parse(readConnectionCredential(credentials, secretsKey)));
    } catch {
      log(JSON.stringify({
        event: 'easybroker.sync_failed', connection_id: connection.connection_id,
        reason: 'invalid_credentials',
      }));
      return true;
    }

    const client = new EasyBrokerClient({
      apiKey: stored.api_key,
      ...(stored.base_url ? { baseUrl: stored.base_url } : {}),
      fetchImpl,
    });
    let cursor = parseCursor(connection.cursor);
    let expected = connection.cursor;
    const completed = new Date(now - overlapMs).toISOString();

    let authFailure: EasyBrokerAuthError | undefined;
    try {
      for (const stream of STREAMS) {
        try {
          let pages = 0;
          let state = cursor[stream] ?? {};
          if (!state.page) state = { ...state, scanSince: state.since, completed };
          do {
            if (pages >= MAX_PAGES_PER_POLL) throw new Error('easybroker page limit exceeded');
            const page = stream === 'properties'
              ? await syncProperties(client, connection, state)
              : stream === 'statuses'
                ? await syncStatuses(client, connection, state)
                : stream === 'contacts'
                  ? await syncContacts(client, connection, state)
                  : await syncContactRequests(client, connection, state);
            state = nextState(page, state, completed);
            cursor = { ...cursor, [stream]: state };
            expected = await commitCursor(connection, expected, cursor);
            pages += 1;
          } while (state.page);
        } catch (error) {
          if (error instanceof EasyBrokerAuthError) {
            authFailure = error;
            break;
          }
          const reason = message(error).slice(0, 200);
          log(JSON.stringify({
            event: 'easybroker.stream_failed', connection_id: connection.connection_id,
            stream,
            reason: message(error).slice(0, 500),
          }));
          // Persist the failure in this stream's watermark; other streams keep their state.
          cursor = {
            ...cursor,
            [stream]: { ...(cursor[stream] ?? {}), last_error: reason, last_error_at: new Date().toISOString() },
          };
          expected = await commitCursor(connection, expected, cursor);
        }
      }
      if (authFailure) {
        await disable(connection, credentials);
        log(JSON.stringify({
          event: 'easybroker.disabled', connection_id: connection.connection_id,
          reason: 'invalid_api_key',
        }));
      } else {
        log(JSON.stringify({ event: 'easybroker.sync', connection_id: connection.connection_id }));
      }
    } catch (error) {
      log(JSON.stringify({
        event: 'easybroker.sync_failed', connection_id: connection.connection_id,
        reason: (error instanceof Error ? error.message : String(error)).slice(0, 500),
      }));
    }
    // Keep the lease on failure too: a stuck account cannot starve the next one.
    return true;
  }

  return { pollOnce };
}
