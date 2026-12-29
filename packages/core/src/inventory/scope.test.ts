import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadAssistantContext } from '../assistant/context.ts';
import { findMentionedHomes, findNamedHomes } from '../assistant/hints.ts';
import { mainUseOfAccount } from '../assistant/main-use.ts';
import { accountA, freshDb, seedLead } from '../conversations/test-support.ts';
import type { Db } from '../db/client.ts';
import { activities, conversations, leadInterests, leadQuestions, leads } from '../db/schema.ts';
import { executeCommand, executeQuery } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';
import { loadPropertyChanges } from './property.ts';
import type { InventoryScope } from './scope.ts';

const EVERYTHING: InventoryScope = { agentTags: [], chatTags: [], propertyId: null };

function writeCtx(scope?: InventoryScope): CommandContext {
  return {
    accountId: accountA,
    actor: { type: 'api_key', id: 'test_key' },
    correlationId: 'scope_test',
    scopes: ['properties:write', 'properties:read', 'connections:write'],
    ...(scope ? { inventoryScope: scope } : {}),
  };
}

const readCtx = (scope?: InventoryScope) => writeCtx(scope);

async function upsert(db: Db, input: Record<string, unknown>): Promise<string> {
  const ref = input.property_id === undefined
    ? { ref_source: 'scope-test', ref_id: `home-${Math.random().toString(36).slice(2)}` }
    : {};
  const result = await executeCommand(db, 'property.upsert', {
    ...ref,
    use: 'residential',
    active: true,
    ...input,
  }, writeCtx()) as { property_id: string };
  return result.property_id;
}

async function house(db: Db, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  return upsert(db, { kind: 'house', name, ...extra });
}

async function listedIds(db: Db, scope?: InventoryScope): Promise<string[]> {
  const result = await executeQuery(db, 'property.list', { limit: 100 }, readCtx(scope)) as {
    items: Array<{ id: string }>;
  };
  return result.items.map((item) => item.id).sort();
}

describe('inventory tags', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it('replaces on a list, keeps when omitted, clears on [], and shows on get and list with the tag filter', async () => {
    const id = await house(db, 'Casa Etiqueta', { tags: ['fractional', 'roof'] });
    await upsert(db, { property_id: id, kind: 'house', name: 'Casa Etiqueta' });
    expect((await executeQuery(db, 'property.get', { property_id: id }, readCtx())) as { tags: string[] })
      .toMatchObject({ tags: ['fractional', 'roof'] });

    await upsert(db, { property_id: id, kind: 'house', name: 'Casa Etiqueta', tags: ['roof'] });
    const listed = await executeQuery(db, 'property.list', { tag: 'roof', limit: 10 }, readCtx()) as {
      items: Array<{ id: string; tags: string[] }>;
    };
    expect(listed.items).toEqual([expect.objectContaining({ id, tags: ['roof'] })]);

    await upsert(db, { property_id: id, kind: 'house', name: 'Casa Etiqueta', tags: [] });
    expect((await executeQuery(db, 'property.get', { property_id: id }, readCtx())) as { tags: string[] })
      .toMatchObject({ tags: [] });
  });

  it('never puts tags on the property brief', async () => {
    const id = await house(db, 'Casa Brief', { tags: ['fractional'] });
    const brief = await executeQuery(db, 'property.brief', { property_id: id }, readCtx());
    expect(brief).not.toHaveProperty('tags');
  });

  it('a home inherits the tags of its ancestors: a development tag reaches its units', async () => {
    const development = await upsert(db, { kind: 'development', name: 'Desarrollo', tags: ['fractional'] });
    const building = await upsert(db, { kind: 'building', name: 'Torre', parent_id: development });
    const unit = await upsert(db, { kind: 'unit', name: 'Depto 4B', parent_id: building });
    const other = await house(db, 'Casa Sin Etiqueta');

    const scope: InventoryScope = { agentTags: [], chatTags: ['fractional'], propertyId: null };
    expect(await listedIds(db, scope)).toEqual([building, development, unit].sort());
    await expect(executeQuery(db, 'property.brief', { property_id: other }, readCtx(scope)))
      .rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('inventory scope', () => {
  let db: Db;
  let inside: string;
  let outside: string;

  beforeEach(async () => {
    db = await freshDb();
    inside = await house(db, 'Casa Roble', {
      tags: ['line-a'], location: { city: 'Puebla', neighborhood: 'Centro' },
    });
    outside = await house(db, 'Torre Pino', {
      tags: ['line-b'], location: { city: 'Monterrey', neighborhood: 'Centro' },
    });
  });

  it('agent and chat tags both must overlap the home', async () => {
    const both = await house(db, 'Casa Ambas', { tags: ['line-a', 'line-b'] });
    const agentOnly = await house(db, 'Casa Solo Agente', { tags: ['line-a'] });
    const scope: InventoryScope = { agentTags: ['line-a'], chatTags: ['line-b'], propertyId: null };
    expect(await listedIds(db, scope)).toEqual([both].sort());
    expect(await listedIds(db, scope)).not.toContain(agentOnly);
  });

  it('a building scope shows its units and not a sibling building', async () => {
    const development = await upsert(db, { kind: 'development', name: 'Desarrollo Dos' });
    const building1 = await upsert(db, { kind: 'building', name: 'Torre Uno', parent_id: development });
    const building2 = await upsert(db, { kind: 'building', name: 'Torre Dos', parent_id: development });
    const unit1 = await upsert(db, { kind: 'unit', name: 'Uno 1', parent_id: building1 });
    const unit2 = await upsert(db, { kind: 'unit', name: 'Dos 1', parent_id: building2 });

    const scope: InventoryScope = { agentTags: [], chatTags: [], propertyId: building1 };
    const ids = await listedIds(db, scope);
    expect(ids).toEqual([building1, unit1].sort());
    expect(ids).not.toContain(building2);
    expect(ids).not.toContain(unit2);
  });

  it('a home outside the scope is not found by brief, search, names, mentions or main use', async () => {
    const scope: InventoryScope = { agentTags: [], chatTags: ['line-a'], propertyId: null };
    await expect(executeQuery(db, 'property.brief', { property_id: outside }, readCtx(scope)))
      .rejects.toMatchObject({ code: 'not_found' });

    const byName = await executeQuery(db, 'property.search', { name: 'Torre Pino' }, readCtx(scope)) as {
      items: unknown[]; name_match?: string;
    };
    expect(byName.items).toEqual([]);
    expect(byName.name_match).toBe('none');

    const mentioned = await findMentionedHomes(db, accountA, ['Torre Pino'], 3, undefined, scope);
    expect(mentioned.homes.map((home) => home.id)).not.toContain(outside);

    const named = await findNamedHomes(db, accountA, ['Torre Pino'], inside, scope);
    expect(named).toEqual([]);

    for (const n of [1, 2, 3]) {
      await upsert(db, { kind: 'house', name: `Casa Comercial ${n}`, use: 'commercial', tags: ['line-b'] });
    }
    expect(await mainUseOfAccount(db, accountA)).toBe('commercial');
    expect(await mainUseOfAccount(db, accountA, scope)).toBe('residential');
  });

  it('a zone and a city that exist only outside the scope are not found or suggested', async () => {
    await executeCommand(db, 'zone.upsert', {
      name: 'Zona Norte', aliases: [], members: [{ city: 'Monterrey' }],
    }, writeCtx());
    const scope: InventoryScope = { agentTags: [], chatTags: ['line-a'], propertyId: null };
    const result = await executeQuery(db, 'property.search', {
      locations: ['Monterrey', 'Zona Norte'],
    }, readCtx(scope)) as { items: unknown[]; locations: Array<{ matched: string; names: string[]; suggestions: string[] }> };
    expect(result.items).toEqual([]);
    expect(result.locations.map((location) => location.matched)).toEqual(['none', 'none']);
    const reported = JSON.stringify(result.locations.map((location) => [location.names, location.suggestions]));
    expect(reported).not.toContain('Monterrey');
    expect(reported).not.toContain('Zona Norte');
  });

  it('a project with members only outside the scope is not found; without a scope nothing changes', async () => {
    const project = await executeCommand(db, 'project.upsert', { name: 'Proyecto Pino' }, writeCtx()) as {
      project_id: string;
    };
    await upsert(db, { kind: 'house', name: 'Casa Del Proyecto', project_id: project.project_id, tags: ['line-b'] });
    const scope: InventoryScope = { agentTags: [], chatTags: ['line-a'], propertyId: null };

    await expect(executeQuery(db, 'project.get', { project_id: project.project_id }, readCtx(scope)))
      .rejects.toMatchObject({ code: 'not_found' });
    expect(await executeQuery(db, 'project.get', { project_id: project.project_id }, readCtx())).toMatchObject({
      member_count: 1,
    });
  });

  it('no scope reads every home as today', async () => {
    expect(await listedIds(db, EVERYTHING)).toEqual([inside, outside].sort());
    expect(await listedIds(db)).toEqual([inside, outside].sort());
  });

  it('an empty scope reads like no scope: a zone with no active home is found the same way', async () => {
    await executeCommand(db, 'zone.upsert', {
      name: 'Zona Sin Casas', aliases: [], members: [{ city: 'Mérida' }],
    }, writeCtx());
    const plain = await executeQuery(db, 'property.search', { locations: ['Zona Sin Casas'] }, readCtx());
    expect(await executeQuery(db, 'property.search', { locations: ['Zona Sin Casas'] }, readCtx(EVERYTHING)))
      .toEqual(plain);
  });

  it('an anchor outside the scope is no anchor: a booking without a home stays without one', async () => {
    const { leadId } = await seedLead(db, { leadPhone: '+525500009004', leadEmail: 'scope4@example.com' });
    await db.update(leads).set({ anchorPropertyId: outside }).where(eq(leads.id, leadId));
    const scope: InventoryScope = { agentTags: [], chatTags: ['line-a'], propertyId: null };
    const booked = await executeCommand(db, 'appointment.book', {
      lead_id: leadId, starts_at: '2030-01-10T16:00:00.000Z', duration_minutes: 60, force: true,
    }, { ...writeCtx(scope), scopes: ['leads:write'] }) as { activity_id: string };
    const [row] = await db.select({ propertyId: activities.propertyId }).from(activities)
      .where(eq(activities.id, booked.activity_id));
    expect(row?.propertyId).toBeNull();
  });

  it('an anchor outside the scope is no anchor: a question without a home is saved without one', async () => {
    const { leadId } = await seedLead(db, { leadPhone: '+525500009005', leadEmail: 'scope5@example.com' });
    await db.update(leads).set({ anchorPropertyId: outside }).where(eq(leads.id, leadId));
    const scope: InventoryScope = { agentTags: [], chatTags: ['line-a'], propertyId: null };
    const received = await executeCommand(db, 'message.receive', {
      lead_id: leadId, body: 'Hola', channel: 'chat',
    }, { ...writeCtx(), scopes: ['leads:write'] }) as { message_id: string };
    await executeCommand(db, 'lead.question_save', {
      lead_id: leadId, message_id: received.message_id, missing: 'mascotas',
    }, { ...writeCtx(scope), scopes: ['leads:write'] });
    const [row] = await db.select({ propertyId: leadQuestions.propertyId }).from(leadQuestions)
      .where(eq(leadQuestions.leadId, leadId));
    expect(row?.propertyId).toBeNull();
  });

  it('a write naming a home outside the scope is refused as an unknown home', async () => {
    const { leadId } = await seedLead(db, { leadPhone: '+525500009003', leadEmail: 'scope3@example.com' });
    const scope: InventoryScope = { agentTags: [], chatTags: ['line-a'], propertyId: null };
    const write = (propertyId: string) => executeCommand(db, 'lead.interest_save', {
      lead_id: leadId, property_id: propertyId, kind: 'interested',
    }, { ...writeCtx(scope), scopes: ['leads:write', 'properties:read'] });
    await expect(write(outside)).rejects.toMatchObject({ message: 'property not found' });
    await expect(write(inside)).resolves.toMatchObject({ property_id: inside });
  });

  it('the assistant context leaves out interests and an anchor outside the scope', async () => {
    const { leadId } = await seedLead(db, { leadPhone: '+525500009001', leadEmail: 'scope1@example.com' });
    await db.update(leads).set({ scopeTags: ['line-a'], anchorPropertyId: outside }).where(eq(leads.id, leadId));
    await db.insert(leadInterests).values([
      { accountId: accountA, leadId, propertyId: inside, interestedAt: new Date() },
      { accountId: accountA, leadId, propertyId: outside, interestedAt: new Date() },
    ]);

    const context = await loadAssistantContext(db, accountA, leadId);
    expect(context!.lead.anchorPropertyId).toBeNull();
    expect(context!.interests.map((interest) => interest.property_id)).toEqual([inside]);
  });

  it('the assistant context reads the pinned agent tags with the chat tags', async () => {
    const { leadId } = await seedLead(db, { leadPhone: '+525500009002', leadEmail: 'scope2@example.com' });
    const config = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, inventory_tags: ['line-b'] },
    }, writeCtx()) as { config_id: string };
    await executeCommand(db, 'message.receive', { lead_id: leadId, body: 'hola' }, {
      ...writeCtx(), scopes: ['leads:write', 'leads:read'],
    });
    await db.update(conversations).set({ assistantConfigId: config.config_id })
      .where(eq(conversations.leadId, leadId));
    await db.update(leads).set({ anchorPropertyId: outside }).where(eq(leads.id, leadId));

    const context = await loadAssistantContext(db, accountA, leadId);
    expect(context!.lead.anchorPropertyId).toBe(outside);
  });
});

describe('property changes', () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  const sale = (price: number) => ({
    financials: { operations: [{ type: 'sale', price, currency: 'MXN' }] },
  });

  it('writes one row per changed operation and none when the value is equal', async () => {
    const id = await house(db, 'Casa Precio', sale(100));
    const since = new Date(0);
    expect(await loadPropertyChanges(db, accountA, [id], since)).toEqual([]);

    await upsert(db, { property_id: id, kind: 'house', name: 'Casa Precio', ...sale(100) });
    expect(await loadPropertyChanges(db, accountA, [id], since)).toEqual([]);

    await upsert(db, { property_id: id, kind: 'house', name: 'Casa Precio', ...sale(150) });
    const changes = await loadPropertyChanges(db, accountA, [id], since);
    expect(changes).toEqual([expect.objectContaining({
      property_id: id, field: 'price', operation: 'sale', rental_period: null,
      old_value: { amount: 100, currency: 'MXN', on_request: false },
      new_value: { amount: 150, currency: 'MXN', on_request: false },
    })]);
  });

  it('folds to the oldest old and newest new, and a value back at its start drops out', async () => {
    const id = await house(db, 'Casa Fold', sale(100));
    for (const price of [150, 200]) {
      await upsert(db, { property_id: id, kind: 'house', name: 'Casa Fold', ...sale(price) });
    }
    expect(await loadPropertyChanges(db, accountA, [id], new Date(0))).toEqual([expect.objectContaining({
      old_value: { amount: 100, currency: 'MXN', on_request: false },
      new_value: { amount: 200, currency: 'MXN', on_request: false },
    })]);

    await upsert(db, { property_id: id, kind: 'house', name: 'Casa Fold', ...sale(100) });
    expect(await loadPropertyChanges(db, accountA, [id], new Date(0))).toEqual([]);
  });

  it('a late update and a new property write no change row', async () => {
    const id = await house(db, 'Casa Tarde', {
      ...sale(100), observed_at: '2026-06-02T00:00:00Z',
    });
    expect(await loadPropertyChanges(db, accountA, [id], new Date(0))).toEqual([]);

    await upsert(db, {
      property_id: id, kind: 'house', name: 'Casa Tarde', ...sale(999), observed_at: '2026-06-01T00:00:00Z',
    });
    expect(await loadPropertyChanges(db, accountA, [id], new Date(0))).toEqual([]);
  });

  it('a unit reads the delivery changes of the parent it inherits delivery from', async () => {
    const development = await upsert(db, {
      kind: 'development', name: 'Entrega', delivery: { stage: 'presale' },
    });
    const unit = await upsert(db, { kind: 'unit', name: 'Entrega 1', parent_id: development });
    await upsert(db, { property_id: development, kind: 'development', name: 'Entrega', delivery: { stage: 'ready' } });

    expect(await loadPropertyChanges(db, accountA, [unit], new Date(0))).toEqual([expect.objectContaining({
      property_id: unit, field: 'delivery',
      old_value: { stage: 'presale', date: null, date_precision: null },
      new_value: { stage: 'ready', date: null, date_precision: null },
    })]);
  });
});
