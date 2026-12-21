import { EventEnvelope, type EventEnvelope as Envelope } from '@temari/contracts';
import { newId } from '@temari/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLaneSubscribers } from './lanes.ts';

const accountId = '018f0000-0000-7000-8000-00000000000a';
const probeAt = '2026-12-04T00:15:00.000Z';

function envelope(type: string, lane: string, source = accountId): Envelope {
  return EventEnvelope.parse({
    specversion: '1.0',
    id: newId(),
    type,
    source: `temari/accounts/${source}`,
    subject: `lane/${lane}`,
    time: '2026-12-04T00:00:00.000Z',
    data: type === 'temari.lane.opened.v1'
      ? { lane, opened_at: '2026-12-04T00:00:00.000Z', probe_at: probeAt }
      : { lane, closed_by: 'resume' },
    temariactor: { type: 'system', id: 'outbox_lanes' },
    temaricorrelation: 'cmd_test',
  });
}

describe('lane subscribers', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs an opened lane as one JSON line with its account, lane and state', async () => {
    const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createLaneSubscribers()['temari.lane.opened.v1']?.[0]!(
      envelope('temari.lane.opened.v1', 'webhook:conn-1'),
    );

    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      level: 'info',
      event: 'temari.lane.opened.v1',
      account_id: accountId,
      lane: 'webhook:conn-1',
      state: 'open',
    });
  });

  it('logs a closed lane as one JSON line', async () => {
    const log = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createLaneSubscribers()['temari.lane.closed.v1']?.[0]!(
      envelope('temari.lane.closed.v1', 'ingest:conn-2'),
    );

    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      level: 'info',
      event: 'temari.lane.closed.v1',
      account_id: accountId,
      lane: 'ingest:conn-2',
      state: 'closed',
    });
  });
});
