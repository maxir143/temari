import { randomUUID } from 'node:crypto';
import {
  EASYBROKER_PROD, EASYBROKER_STAGING, EasyBrokerAuthError, EasyBrokerClient,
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
        };
      }
    }
    return result;
  } catch {
    return {};
  }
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
    const since = state.since ?? state.completed;
    if (since) result[stream] = { since };
  }
  return result;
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
  function rowSkipped(
    stream: Stream, row: unknown, reason: string,
  ): void {
    log(JSON.stringify({
      event: 'easybroker.row_skipped',
      stream,
      row_id: rowId(row),
      reason: reason.slice(0, 200),
    }));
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
        rowSkipped('properties', row, 'invalid_row');
        continue;
      }
      try {
        const property = await client.getProperty(row.public_id);
        // Status arrives from its own stream; a detail-only row must not change lifecycle.
        await accept(connection, { kind: 'property', property, listing_status: null });
      } catch (error) {
        if (error instanceof EasyBrokerAuthError) throw error;
        rowSkipped('properties', row, error instanceof Error ? error.message : String(error));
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
        rowSkipped('statuses', row, 'invalid_row');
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
        rowSkipped('statuses', row, error instanceof Error ? error.message : String(error));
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
        rowSkipped('contacts', row, 'invalid_row');
        continue;
      }
      try {
        const contact = await client.getContact(row.id as number | string);
        await accept(connection, { kind: 'contact', contact });
      } catch (error) {
        if (error instanceof EasyBrokerAuthError) throw error;
        rowSkipped('contacts', row, error instanceof Error ? error.message : String(error));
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
      if (!isRecord(row) || row.id === undefined || row.id === null) {
        rowSkipped('contact_requests', row, 'invalid_row');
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
        rowSkipped('contact_requests', row, error instanceof Error ? error.message : String(error));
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
          log(JSON.stringify({
            event: 'easybroker.stream_failed', connection_id: connection.connection_id,
            stream,
            reason: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          }));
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
