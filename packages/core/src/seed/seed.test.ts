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
  actor: { type: 'user' as const, id: handle.account.userId },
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
  });

  it('es-empty leaves the account empty', async () => {
    const db = await createTestDb();
    const handle = await seedScenario(db, 'es-empty');
    const leads = await executeQuery(db, 'lead.list', {}, read(handle)) as { items: unknown[] };
    expect(leads.items).toHaveLength(0);
  });
});
