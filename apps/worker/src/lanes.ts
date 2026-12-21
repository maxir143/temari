import {
  accountFromSource,
  laneClosedV1,
  laneOpenedV1,
  type EventType,
} from '@temari/contracts';
import { log, meter } from '@temari/core/telemetry';
import type { Subscriber } from './subscribers.ts';

function laneKind(lane: string): 'ingest' | 'webhook' {
  return lane.startsWith('ingest') ? 'ingest' : 'webhook';
}

function logLane(event: string, accountId: string | null, lane: string, state: string): void {
  log('info', event, { account_id: accountId, lane, state });
}

/** Lane breaker state is a structured log line and metric for the host to alert on. */
export function createLaneSubscribers(): Partial<Record<EventType, Subscriber[]>> {
  return {
    [laneOpenedV1.type]: [
      async (envelope) => {
        const { lane } = laneOpenedV1.data.parse(envelope.data);
        logLane(envelope.type, accountFromSource(envelope.source), lane, 'open');
        meter().createCounter('temari.lane.opened').add(1, { kind: laneKind(lane) });
      },
    ],
    [laneClosedV1.type]: [
      async (envelope) => {
        const { lane } = laneClosedV1.data.parse(envelope.data);
        logLane(envelope.type, accountFromSource(envelope.source), lane, 'closed');
        meter().createCounter('temari.lane.closed').add(1, { kind: laneKind(lane) });
      },
    ],
  };
}
