import {
  accountFromSource,
  laneClosedV1,
  laneOpenedV1,
  type EventType,
} from '@temari/contracts';
import { loadAlertRecipients, type Db } from '@temari/core';
import type { Mailer } from './email.ts';
import type { Subscriber } from './subscribers.ts';

const LANE_KINDS: Record<string, string> = {
  ingest: 'ingesta',
  send: 'envío',
  webhook: 'webhook',
};

function laneKind(lane: string): string {
  return LANE_KINDS[lane.split(':')[0] ?? ''] ?? 'eventos';
}

function logLane(event: string, accountId: string | null, lane: string, state: string): void {
  console.log(JSON.stringify({ event, account_id: accountId, lane, state }));
}

/** Opened alerts owners/admins once per delivery; closed only logs. */
export function createLaneSubscribers({ db, mailer }: {
  db: Db;
  mailer: Mailer;
}): Partial<Record<EventType, Subscriber[]>> {
  return {
    [laneOpenedV1.type]: [
      async (envelope) => {
        const { lane, probe_at } = laneOpenedV1.data.parse(envelope.data);
        const accountId = accountFromSource(envelope.source);
        logLane(envelope.type, accountId, lane, 'open');
        if (!accountId) return;

        // Only the kind and the probe time are business facts; last_error can carry vendor text.
        const text = [
          'Hola:',
          '',
          `Algunos eventos están en pausa: la cola de ${laneKind(lane)} se ha pausado automáticamente.`,
          'No se pierde ningún dato: los eventos están esperando y se reintentan automáticamente a las ' + probe_at + '.',
          'Puedes reanudar la cola desde el panel o contactar al administrador de la plataforma.',
        ].join('\n');
        for (const to of await loadAlertRecipients(db, accountId)) {
          await mailer.send({
            to,
            subject: 'Algunos eventos están en pausa',
            text,
            idempotencyKey: `${envelope.id}:${to}`,
          });
        }
      },
    ],
    [laneClosedV1.type]: [
      async (envelope) => {
        const { lane } = laneClosedV1.data.parse(envelope.data);
        logLane(envelope.type, accountFromSource(envelope.source), lane, 'closed');
      },
    ],
  };
}
