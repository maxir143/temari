import { randomUUID } from 'node:crypto';
import {
  EASYBROKER_PROD, EASYBROKER_STAGING, EasyBrokerAuthError, EasyBrokerClient,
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

type Watermark = {
  properties?: string;
  statuses?: string;
  contacts?: string;
  contact_requests?: string;
};

type Stream = keyof Watermark;

export type EasyBrokerPollerConfig = {
  db: Db;
  secretsKey: SecretKey;
  fetchImpl?: typeof fetch;
  handlers?: Partial<Record<CommandName, Handler>>;
  owner?: string;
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
};

const PROCESS_OWNER = randomUUID();
const SOURCE = 'easybroker';
const STREAMS: Stream[] = ['properties', 'statuses', 'contacts', 'contact_requests'];
const credentialsSchema = z.object({
  api_key: z.string().min(1),
  base_url: z.enum([EASYBROKER_PROD, EASYBROKER_STAGING]).optional(),
});

function parseCursor(raw: string | null): Watermark {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Watermark;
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

export function createEasyBrokerPoller(config: EasyBrokerPollerConfig) {
  const {
    db, secretsKey, fetchImpl = fetch,
    owner = PROCESS_OWNER, log = console.log,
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
    const result = await executeCommand(db, 'connection.lease_mailbox', {
      owner, sources: [SOURCE], lease_seconds: leaseSeconds,
    }, systemContext(), config.handlers) as Lease | null;
    return result ?? null;
  }

  async function release(connection: Lease): Promise<void> {
    await executeCommand(db, 'connection.release_lease', {
      connection_id: connection.connection_id, owner,
    }, context(connection.connection_id, connection.account_id), config.handlers);
  }

  async function disable(connection: Lease): Promise<void> {
    await executeCommand(db, 'connection.disable', {
      connection_id: connection.connection_id,
    }, context(connection.connection_id, connection.account_id), config.handlers);
  }

  async function commitCursor(
    connection: Lease,
    expected: string | null,
    next: Watermark,
  ): Promise<string> {
    const cursor = JSON.stringify(next);
    const result = await executeCommand(db, 'connection.set_cursor', {
      connection_id: connection.connection_id,
      owner,
      expected_cursor: expected,
      cursor,
    }, context(connection.connection_id, connection.account_id), config.handlers) as { updated: boolean };
    if (!result.updated) throw new Error('easybroker lease lost');
    return cursor;
  }

  async function accept(connection: Lease, payload: unknown): Promise<void> {
    if (!isEasyBrokerEnvelope(payload)) throw new Error('easybroker invalid inbound payload');
    await executeCommand(db, 'inbound.accept', {
      connection_id: connection.connection_id,
      payload,
    }, context(connection.connection_id, connection.account_id), config.handlers);
  }

  async function syncProperties(
    client: EasyBrokerClient, connection: Lease, since: string | undefined,
  ): Promise<void> {
    const [properties, statuses] = await Promise.all([
      client.list('properties', { 'search[updated_after]': since, limit: 50 }),
      client.list('listing_statuses', { 'search[updated_after]': since, limit: 50 }),
    ]);
    const statusById = new Map<string, { status: string; updated_at: string }>();
    for (const row of statuses) {
      if (!isRecord(row)) continue;
      if (typeof row.public_id === 'string' && typeof row.status === 'string'
        && typeof row.updated_at === 'string') {
        statusById.set(row.public_id, { status: row.status, updated_at: row.updated_at });
      }
    }
    const ids = new Set<string>([
      ...properties.map((row) => isRecord(row) ? row.public_id : undefined)
        .filter((id): id is string => typeof id === 'string'),
      ...statusById.keys(),
    ]);
    for (const id of ids) {
      const property = await client.getProperty(id);
      await accept(connection, {
        kind: 'property',
        property,
        listing_status: statusById.get(id) ?? null,
      });
    }
  }

  async function syncContacts(
    client: EasyBrokerClient, connection: Lease, since: string | undefined,
  ): Promise<void> {
    const rows = await client.list('contacts', { 'search[updated_after]': since, limit: 50 });
    for (const row of rows) {
      if (!isRecord(row)) continue;
      if (!Number.isInteger(row.id) && typeof row.id !== 'string') continue;
      const contact = await client.getContact(row.id as number | string);
      await accept(connection, { kind: 'contact', contact });
    }
  }

  async function syncContactRequests(
    client: EasyBrokerClient, connection: Lease, since: string | undefined,
  ): Promise<void> {
    const rows = await client.list('contact_requests', { happened_after: since, limit: 50 });
    const contacts = new Map<string, unknown>();
    for (const row of rows) {
      if (!isRecord(row)) continue;
      let contact: unknown = null;
      const contactId = row.contact_id;
      if (typeof contactId === 'string' || typeof contactId === 'number') {
        const key = String(contactId);
        if (!contacts.has(key)) contacts.set(key, await client.getContact(contactId));
        contact = contacts.get(key) ?? null;
      }
      await accept(connection, { kind: 'contact_request', request: row, contact });
    }
  }

  async function pollOnce(now = Date.now()): Promise<void> {
    const connection = await lease();
    if (!connection) return;

    const loaded = await loadConnectionForSource(db, connection.connection_id, SOURCE);
    let stored: z.infer<typeof credentialsSchema>;
    try {
      if (!loaded?.credentials) throw new Error('missing credentials');
      stored = credentialsSchema.parse(JSON.parse(readConnectionCredential(loaded.credentials, secretsKey)));
    } catch {
      await release(connection);
      log(JSON.stringify({
        event: 'easybroker.sync_failed', connection_id: connection.connection_id,
        reason: 'invalid_credentials',
      }));
      return;
    }

    const client = new EasyBrokerClient({
      apiKey: stored.api_key,
      ...(stored.base_url ? { baseUrl: stored.base_url } : {}),
      fetchImpl,
    });
    const cursor = parseCursor(connection.cursor);
    const completed = new Date(now - overlapMs).toISOString();

    try {
      for (const stream of STREAMS) {
        const since = cursor[stream];
        if (stream === 'properties') {
          await syncProperties(client, connection, since);
        } else if (stream === 'contacts') {
          await syncContacts(client, connection, since);
        } else if (stream === 'contact_requests') {
          await syncContactRequests(client, connection, since);
        }
        // Listing statuses are consumed inside syncProperties; no second pass.
      }
      // One commit: a failed stream must not advance any watermark and skip a backfill row.
      await commitCursor(connection, connection.cursor, {
        ...cursor,
        properties: completed,
        statuses: completed,
        contacts: completed,
        contact_requests: completed,
      });
      log(JSON.stringify({ event: 'easybroker.sync', connection_id: connection.connection_id }));
    } catch (error) {
      if (error instanceof EasyBrokerAuthError) {
        await disable(connection);
        log(JSON.stringify({
          event: 'easybroker.disabled', connection_id: connection.connection_id,
          reason: 'invalid_api_key',
        }));
      } else {
        await release(connection);
        log(JSON.stringify({
          event: 'easybroker.sync_failed', connection_id: connection.connection_id,
          reason: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        }));
      }
    }
  }

  return { pollOnce };
}
