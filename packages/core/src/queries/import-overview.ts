import { importOverview } from '@temari/contracts';
import { and, asc, count, countDistinct, eq, inArray, isNotNull } from 'drizzle-orm';
import { connections, inboundRecords, propertyExternalRefs } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

type Stream = 'properties' | 'statuses' | 'contacts' | 'contact_requests';
type StreamState = {
  since?: string;
  scanSince?: string;
  completed?: string;
  last_error?: string;
  last_error_at?: string;
};

const STREAMS: Stream[] = ['properties', 'statuses', 'contacts', 'contact_requests'];
/** Sources whose vendor rows arrive through an import stream. */
const STREAM_SOURCES = new Set(['easybroker']);

/** Lenient read of a stored watermark: a corrupt stream must not fail the overview. */
function parseStreams(raw: string | null): Partial<Record<Stream, StreamState>> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Partial<Record<Stream, StreamState>> = {};
    for (const stream of STREAMS) {
      const value = (parsed as Record<string, unknown>)[stream];
      if (!isRecord(value)) continue;
      result[stream] = {
        ...(typeof value.since === 'string' ? { since: value.since } : {}),
        ...(typeof value.scanSince === 'string' ? { scanSince: value.scanSince } : {}),
        ...(typeof value.completed === 'string' ? { completed: value.completed } : {}),
        ...(typeof value.last_error === 'string' ? { last_error: value.last_error } : {}),
        ...(typeof value.last_error_at === 'string' ? { last_error_at: value.last_error_at } : {}),
      };
    }
    return result;
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const importOverviewHandler: QueryHandler = async (tx, input, ctx) => {
  importOverview.input.parse(input);

  const rows = await tx
    .select({
      id: connections.id,
      source: connections.source,
      status: connections.status,
      cursor: connections.cursor,
    })
    .from(connections)
    .where(eq(connections.accountId, ctx.accountId))
    .orderBy(asc(connections.createdAt), asc(connections.id));
  if (rows.length === 0) return { items: [] };

  const connectionIds = rows.map((row) => row.id);
  const sources = [...new Set(rows.map((row) => row.source))];

  // Grouped counts: one query per measure, never one per connection.
  const [propertyCounts, leadCounts, blockedCounts] = await Promise.all([
    tx
      .select({
        source: propertyExternalRefs.source,
        // A merge keeps several external ids on one property: count properties, not refs.
        total: countDistinct(propertyExternalRefs.propertyId),
      })
      .from(propertyExternalRefs)
      .where(and(
        eq(propertyExternalRefs.accountId, ctx.accountId),
        inArray(propertyExternalRefs.source, sources),
      ))
      .groupBy(propertyExternalRefs.source),
    tx
      .select({
        connectionId: inboundRecords.connectionId,
        total: countDistinct(inboundRecords.leadId),
      })
      .from(inboundRecords)
      .where(and(
        eq(inboundRecords.accountId, ctx.accountId),
        inArray(inboundRecords.connectionId, connectionIds),
        isNotNull(inboundRecords.leadId),
      ))
      .groupBy(inboundRecords.connectionId),
    tx
      .select({ connectionId: inboundRecords.connectionId, total: count() })
      .from(inboundRecords)
      .where(and(
        eq(inboundRecords.accountId, ctx.accountId),
        inArray(inboundRecords.connectionId, connectionIds),
        eq(inboundRecords.status, 'blocked'),
      ))
      .groupBy(inboundRecords.connectionId),
  ]);

  const propertiesBySource = new Map(propertyCounts.map((row) => [row.source, row.total]));
  const leadsByConnection = new Map(leadCounts.map((row) => [row.connectionId, row.total]));
  const blockedByConnection = new Map(blockedCounts.map((row) => [row.connectionId, row.total]));
  // Property refs carry no connection provenance, so their total is a source measure:
  // report it once, on the source's first connection, and leave the rest empty.
  const primaryBySource = new Map<string, string>();
  for (const row of rows) {
    if (!primaryBySource.has(row.source)) primaryBySource.set(row.source, row.id);
  }

  return {
    items: rows.map((row) => {
      const streams = parseStreams(row.cursor);
      return {
        connection_id: row.id,
        source: row.source,
        status: row.status,
        streams: STREAM_SOURCES.has(row.source)
          ? STREAMS.map((stream) => ({
            stream,
            since: streams[stream]?.since ?? null,
            completed: streams[stream]?.completed ?? null,
            scanSince: streams[stream]?.scanSince ?? null,
            last_error: streams[stream]?.last_error ?? null,
            last_error_at: streams[stream]?.last_error_at ?? null,
          }))
          : [],
        counts: {
          properties: primaryBySource.get(row.source) === row.id
            ? propertiesBySource.get(row.source) ?? 0
            : null,
          leads: leadsByConnection.get(row.id) ?? 0,
          blocked: blockedByConnection.get(row.id) ?? 0,
        },
      };
    }),
  };
};
