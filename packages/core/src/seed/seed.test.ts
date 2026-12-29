import { describe, expect, it } from 'vitest';
import { executeQuery } from '../queries/pipeline.ts';
import { createTestDb } from '../testing.ts';
import { scenarioEmail, scenarios, seedScenario, type SeedHandle } from './index.ts';

const names = Object.keys(scenarios);

/** Faker-derived values only: ids come from newId() and differ per run. */
function values(handle: SeedHandle) {
  const leads = Object.values(handle.leads).flat();
  return {
    account: handle.account.name,
    projects: handle.projects.map((p) => p.name),
    properties: handle.properties.map((p) => [p.name, p.price]),
    leads: leads.map((l) => [l.name, l.phone, l.email]),
  };
}

const read = (handle: SeedHandle) => ({
  accountId: handle.account.accountId,
  actor: { type: 'api_key' as const, id: 'seed-test' },
  correlationId: 'seed-test',
  scopes: ['leads:read' as const, 'properties:read' as const],
});

describe('seed scenarios', () => {
  it.each(names)('%s runs on a fresh db and logs in with its fixed email', async (name) => {
    const handle = await seedScenario(await createTestDb(), name);
    expect(handle.account.email).toBe(scenarioEmail(name));
  });

  it('gives the same faker values for the same scenario on two dbs', async () => {
    const first = await seedScenario(await createTestDb(), 'mx-broker');
    const second = await seedScenario(await createTestDb(), 'mx-broker');
    expect(values(first)).toEqual(values(second));
    expect(first.leads.new[0]!.leadId).not.toBe(second.leads.new[0]!.leadId);
  });

  it('seeded rows are readable through core queries scoped to the account', async () => {
    const db = await createTestDb();
    const handle = await seedScenario(db, 'mx-broker');
    const ctx = read(handle);

    const leads = await executeQuery(db, 'lead.list', { limit: 100 }, ctx) as { items: { stage: string }[] };
    const stages = (stage: string) => leads.items.filter((lead) => lead.stage === stage).length;
    expect(leads.items).toHaveLength(12);
    expect([stages('new'), stages('contacted'), stages('appointment'), stages('trash')]).toEqual([6, 2, 2, 2]);

    const properties = await executeQuery(db, 'property.list', {}, ctx) as { items: unknown[] };
    expect(properties.items).toHaveLength(6);
    const projects = await executeQuery(db, 'project.list', {}, ctx) as { items: unknown[] };
    expect(projects.items).toHaveLength(1);

    const contacted = handle.leads.contacted[0]!;
    const messages = await executeQuery(db, 'lead.messages', { lead_id: contacted.leadId }, ctx) as { messages: unknown[] };
    expect(messages.messages).toHaveLength(2);

    const leadLog = await executeQuery(db, 'lead.log_list', { lead_id: contacted.leadId }, ctx) as {
      items: unknown[];
    };
    expect(leadLog.items).toHaveLength(3);

    const knowledge = await executeQuery(db, 'knowledge.list', {}, ctx) as {
      notes: Array<{ topic: string }>;
    };
    expect(knowledge.notes).toHaveLength(6);
    expect(knowledge.notes.filter((note) => note.topic === 'complaint')).toHaveLength(1);
    expect(knowledge.notes.filter((note) => note.topic === 'legal')).toHaveLength(1);

    const appointments = await executeQuery(db, 'appointment.list', {}, ctx) as {
      items: Array<{ lead_id: string | null; property_id: string | null }>;
    };
    expect(appointments.items).toHaveLength(3);
    const leadVisits = appointments.items.filter((item) => item.lead_id !== null);
    expect(leadVisits).toHaveLength(2);
    expect(leadVisits.every((item) => item.property_id !== null)).toBe(true);
    const busyTime = appointments.items.filter((item) => item.lead_id === null);
    expect(busyTime).toHaveLength(1);
    expect(busyTime[0]?.property_id).toBeNull();
  });

  it('mx-multi-agent shows four agents: two calendars, tagged homes, a building and one lead each', async () => {
    const db = await createTestDb();
    const handle = await seedScenario(db, 'mx-multi-agent');
    const ctx = read(handle);

    const calendars = await executeQuery(db, 'calendar.list', {}, ctx) as { items: { name: string; timezone: string }[] };
    expect(calendars.items.map((calendar) => [calendar.name, calendar.timezone])).toEqual([['madrid', 'Europe/Madrid']]);

    const properties = await executeQuery(db, 'property.list', {}, ctx) as { items: { name: string; tags: string[] }[] };
    expect(properties.items).toHaveLength(9);
    expect(properties.items.filter((item) => item.tags.includes('fractional')).map((item) => item.name))
      .toEqual(['Casa Jardines del Pedregal']);
    expect(properties.items.filter((item) => item.tags.includes('espana'))).toHaveLength(2);

    const building = handle.properties.find((property) => property.name === 'Edificio Álamos 45')!;
    const leads = await Promise.all(handle.leads.new.map((lead) => executeQuery(db, 'lead.get', { lead_id: lead.leadId }, ctx))) as {
      playbook: string;
      language: string | null;
      scope: { property_id: string | null };
    }[];
    expect(leads.map((lead) => [lead.playbook, lead.language])).toEqual([
      ['mx_sales', 'es'],
      ['es_online', 'en'],
      ['building', 'es'],
      ['fractional', 'es'],
    ]);
    expect(leads[2]!.scope.property_id).toBe(building.propertyId);
  });

  it('es-empty leaves the account empty', async () => {
    const db = await createTestDb();
    const handle = await seedScenario(db, 'es-empty');
    const leads = await executeQuery(db, 'lead.list', {}, read(handle)) as { items: unknown[] };
    expect(leads.items).toHaveLength(0);
  });

  it('uses the email option for the seeded account and returns its key', async () => {
    const db = await createTestDb();
    const email = 'valeria.ortega@inmobiliaria-ejemplo.mx';
    const handle = await seedScenario(db, 'es-empty', { email });
    expect(handle.account.email).toBe(email);
    expect(handle.account.apiKey).toMatch(/^tmr_/);
  });

  it('binds the chat model when model options are given', async () => {
    const db = await createTestDb();
    const handle = await seedScenario(db, 'es-empty', {
      secretsKey: `${'a'.repeat(43)}=`,
      model: { provider: 'openai', apiKey: 'sk-test-1234567890', modelId: 'gpt-4.1-mini' },
    });
    const slots = await executeQuery(db, 'model_slot.list', {}, {
      ...read(handle),
      scopes: ['connections:write'],
    }) as { items: { slot: string; provider: string | null; model_id: string | null }[] };
    expect(slots.items.find((item) => item.slot === 'chat')).toMatchObject({
      provider: 'openai',
      model_id: 'gpt-4.1-mini',
    });
  });

  it('leaves the chat slot unbound without model options', async () => {
    const db = await createTestDb();
    const handle = await seedScenario(db, 'es-empty');
    const slots = await executeQuery(db, 'model_slot.list', {}, {
      ...read(handle),
      scopes: ['connections:write'],
    }) as { items: { slot: string; secret_id: string | null; provider: string | null; model_id: string | null }[] };
    expect(slots.items.find((item) => item.slot === 'chat')).toMatchObject({
      secret_id: null,
      provider: null,
      model_id: null,
    });
  });
});
