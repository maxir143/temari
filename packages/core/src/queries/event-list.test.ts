import { describe, expect, it } from 'vitest';
import { createTestAccount, createTestDb } from '../testing.ts';
import { executeQuery } from './pipeline.ts';

type EventList = {
  groups: { label: string; events: { value: string; label: string }[] }[];
};

describe('event.list', () => {
  it('derives public event choices from the contract catalog', async () => {
    const db = await createTestDb();
    const { ctx } = await createTestAccount(db);

    const result = await executeQuery(db, 'event.list', {}, ctx) as EventList;
    const values = result.groups.flatMap((group) => group.events.map((event) => event.value));

    expect(values).toContain('temari.lead.ingested.v1');
    expect(values).toContain('temari.property.ingested.v1');
    expect(values).not.toContain('temari.inbound.received.v1');
    expect(values).not.toContain('temari.auth.otp_requested.v1');
    expect(result.groups.map((group) => group.label)).toEqual([
      'Leads', 'Citas', 'Mensajes', 'Bajas', 'Sistema', 'Propiedades', 'Proyectos',
    ]);
    expect(result.groups[2]?.events.map((event) => event.value)).toEqual([
      'temari.message.received.v1',
      'temari.message.delivery_requested.v1',
      'temari.message.edited.v1',
      'temari.message.sent.v1',
      'temari.message.failed.v1',
      'temari.message.withheld.v1',
    ]);
    expect(result.groups[0]?.events.map((event) => event.value)).toEqual([
      'temari.lead.ingested.v1',
      'temari.lead.reinquired.v1',
      'temari.lead.contact_saved.v1',
      'temari.lead.qualified.v1',
      'temari.lead.question_saved.v1',
      'temari.lead.question_answered.v1',
      'temari.lead.handed_off.v1',
      'temari.lead.handoff_unanswered.v1',
      'temari.lead.assistant_resumed.v1',
      'temari.lead.stage_changed.v1',
      'temari.lead.merged.v1',
    ]);
  });
});
