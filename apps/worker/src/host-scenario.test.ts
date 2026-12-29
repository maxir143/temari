import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SecretKey } from '@temari/core';
import { createDefaultHandlers, newId, type Db } from '@temari/core';
import { createTestDb, schema } from '@temari/core/testing';
import { and, eq, sql } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../api/src/app.ts';
import { drainOnce } from './drain.ts';
import { createSubscribers } from './subscribers.ts';

// A fake host: it talks to the API app and to a signed webhook listener only.
// The model is a mock that acts from the prompt and the tool results it gets back.

const OPERATOR_KEY = 'operator-secret';
const SECRETS_KEY = `${'a'.repeat(43)}=` as SecretKey;
const MX = 'America/Mexico_City';
const MADRID = 'Europe/Madrid';
const FIRST_CONTACT = '(nuevo lead, primer contacto)';
const DELIVERY = 'temari.message.delivery_requested.v1';
const ENGLISH_MARK = 'escribe toda la respuesta en inglés';

type App = ReturnType<typeof createApp>;
type Json = Record<string, any>;
type Prompt = Array<{ role: string; content: unknown }>;
type Step = { call: string; input: Record<string, unknown> } | { text: string };
type Ctx = {
  lead: string;
  english: boolean;
  first: boolean;
  prompt: string;
  result: (tool: string) => Json | undefined;
};
type Brain = (ctx: Ctx) => Step;
type Seen = { lead: string; english: boolean; prompt: string; step: Step };

/** The last user message is the lead's newest words, or the first-contact marker. */
function lastUserText(prompt: Prompt): string {
  const last = prompt.filter((message) => message.role === 'user').at(-1);
  if (typeof last?.content === 'string') return last.content;
  if (!Array.isArray(last?.content)) return '';
  return last.content.map((part: Json) => (part.type === 'text' ? part.text : '')).join(' ');
}

/** The newest output of a tool called in this turn, as the model sees it in the prompt. */
function toolOutput(prompt: Prompt, tool: string): Json | undefined {
  for (const message of prompt) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content as Json[]) {
      if (part.type === 'tool-result' && part.toolName === tool) return part.output?.value;
    }
  }
  return undefined;
}

function modelFor(brain: Brain, seen: Seen[]) {
  return new MockLanguageModelV4({
    modelId: 'mock-model',
    doGenerate: async ({ prompt: input }) => {
      const messages = input as unknown as Prompt;
      const lead = lastUserText(messages);
      const prompt = JSON.stringify(messages);
      const english = prompt.includes(ENGLISH_MARK);
      const step = brain({
        lead,
        english,
        first: lead === FIRST_CONTACT,
        prompt,
        result: (tool) => toolOutput(messages, tool),
      });
      seen.push({ lead, english, prompt, step });
      const usage = {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      };
      if ('text' in step) {
        return {
          content: [{ type: 'text' as const, text: step.text }],
          finishReason: { unified: 'stop' as const, raw: 'stop' },
          usage,
          warnings: [],
        };
      }
      return {
        content: [{
          type: 'tool-call' as const,
          toolCallId: newId(),
          toolName: step.call,
          input: JSON.stringify(step.input),
        }],
        finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
        usage,
        warnings: [],
      };
    },
  });
}

const realNow = Date.now;

function offsetOf(timeZone: string, at: number): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!) - at;
}

/** The first `weekday` (Sun..Sat) after today in the zone, so every fixed time lies in the real future. */
function nextAt(timeZone: string, weekday: string, time: string, daysAhead = 0): Date {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  for (let offset = 1; offset <= 14; offset += 1) {
    const guess = Date.UTC(year, month - 1, day + offset, hour, minute);
    const at = new Date(guess - offsetOf(timeZone, guess));
    const name = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at);
    if (name === weekday && daysAhead === 0) return at;
    if (name === weekday) daysAhead -= 1;
  }
  throw new Error(`no ${weekday} ${time} in ${timeZone}`);
}

/** Local time of an instant as the book_appointment input expects it. */
function localInput(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(iso)).replace(' ', 'T');
}

function verifySignature(secret: string, headers: Record<string, string | string[] | undefined>, body: string): boolean {
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const expected = createHmac('sha256', key)
    .update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${body}`)
    .digest('base64');
  return headers['webhook-signature'] === `v1,${expected}`;
}

type Accepted = { id: string; verified: boolean; envelope: Json };

/** The host's endpoint: 200 when up, 503 when down. Only accepted deliveries are recorded. */
async function startListener() {
  const state = { secret: '', down: false, accepted: [] as Accepted[], refused: 0 };
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => { raw += chunk; });
    req.on('end', () => {
      if (state.down) {
        state.refused += 1;
        res.writeHead(503).end();
        return;
      }
      const id = String(req.headers['webhook-id']);
      state.accepted.push({
        id,
        verified: verifySignature(state.secret, req.headers, raw),
        envelope: JSON.parse(raw),
      });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    state,
    url: `http://127.0.0.1:${port}/hook`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

type World = {
  db: Db;
  app: App;
  key: string;
  listener: Awaited<ReturnType<typeof startListener>>;
  seen: Seen[];
  receipted: Set<string>;
  subs: ReturnType<typeof createSubscribers>;
  setNow(at: Date): void;
  command(name: string, body: object, headers?: Record<string, string>): Promise<{ status: number; body: Json }>;
  query(name: string, body: object): Promise<{ status: number; body: Json }>;
  settle(): Promise<void>;
  close(): Promise<void>;
};

let shift = 0;
function shiftClock(at: Date): void {
  shift = at.getTime() - realNow();
}

async function openWorld(start: Date, brain: Brain): Promise<World> {
  const db = await createTestDb();
  const handlers = createDefaultHandlers({ secretsKey: SECRETS_KEY, allowPrivateWebhook: true });
  const app = createApp({ db, operatorKey: OPERATOR_KEY, handlers });
  const json = { 'Content-Type': 'application/json' };
  const created = await app.request('/v1/commands/account.create', {
    method: 'POST',
    headers: { ...json, Authorization: `Bearer ${OPERATOR_KEY}` },
    body: JSON.stringify({
      name: 'Inmobiliaria Norte', email: `broker-${newId()}@example.test`,
      country: 'MX', timezone: MX,
    }),
  });
  const key = ((await created.json()) as { api_key: string }).api_key;

  const listener = await startListener();
  const subscription = await app.request('/v1/commands/webhook.create', {
    method: 'POST',
    headers: { ...json, Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      url: listener.url,
      event_types: [
        'temari.lead.ingested.v1',
        'temari.message.delivery_requested.v1',
        'temari.appointment.booked.v1',
      ],
    }),
  });
  listener.state.secret = ((await subscription.json()) as { secret: string }).secret;

  // The worker clock is the real clock moved to `start`: visit helpers read Date.now() directly, and it keeps running.
  shiftClock(start);
  const clockSpy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
  const seen: Seen[] = [];
  const model = modelFor(brain, seen);
  const world: World = {
    db, app, key, listener, seen,
    receipted: new Set(),
    subs: [] as unknown as World['subs'],
    setNow(at: Date) { shiftClock(at); },
    command: (name, body, headers = {}) => call(`/v1/commands/${name}`, body, headers),
    query: (name, body) => call(`/v1/queries/${name}`, body, {}),
    settle,
    close: async () => {
      clockSpy.mockRestore();
      await listener.close();
    },
  };
  world.subs = createSubscribers({
    db,
    secretsKey: SECRETS_KEY,
    assistant: {
      model, modelId: 'mock-model', handlers,
      now: () => new Date(Date.now()),
      sleep: async () => {},
    },
    webhook: { allowPrivate: true },
    handlers,
  });

  async function call(path: string, body: object, headers: Record<string, string>) {
    const res = await app.request(path, {
      method: 'POST',
      headers: { ...json, Authorization: `Bearer ${key}`, ...headers },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) as Json : {} };
  }

  /** Drain the outbox with the real subscribers, then send the host receipts for accepted replies. */
  async function settle() {
    for (let round = 0; round < 100; round += 1) {
      const drained = await drainOnce(db, world.subs, 10);
      let receipts = 0;
      for (const delivery of listener.state.accepted) {
        const data = delivery.envelope.data as Json;
        if (delivery.envelope.type !== DELIVERY || world.receipted.has(data.message_id)) continue;
        world.receipted.add(data.message_id);
        await world.command('message.delivery', { message_id: data.message_id, status: 'sent' });
        receipts += 1;
      }
      if (drained === 0 && receipts === 0) return;
    }
    throw new Error('outbox did not settle');
  }

  return world;
}

/** Test-only time travel: the outbox and lanes read the database clock, so due rows are made due now. */
async function dueVisitReminders(db: Db) {
  await db.update(schema.outbox).set({ availableAt: sql`now()` }).where(and(
    eq(schema.outbox.type, 'temari.assistant.due.v1'),
    eq(schema.outbox.status, 'queued'),
    sql`${schema.outbox.envelope}->'data'->>'purpose' = 'visit_reminder'`,
  ));
}

async function retryWindowsOpen(db: Db) {
  await db.update(schema.outbox).set({ availableAt: sql`now()` }).where(and(
    eq(schema.outbox.type, 'temari.webhook.delivery_requested.v1'),
    eq(schema.outbox.status, 'queued'),
  ));
  await db.update(schema.outboxLanes).set({ probeAt: sql`now()` }).where(eq(schema.outboxLanes.state, 'open'));
}

async function setupAccount(w: World) {
  const ok = async (name: string, body: object) => {
    const res = await w.command(name, body);
    if (res.status !== 200) throw new Error(`${name} failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  await ok('account.first_contact_set', { setting: 'auto' });
  await ok('availability.set', {
    timezone: MX,
    slots: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1080 })),
  });
  await ok('calendar.set', {
    name: 'madrid',
    timezone: MADRID,
    visit_capacity: 1,
    slots: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1080 })),
  });
  const playbooks: Record<string, object> = {
    mx_sales: { language: 'es', inventory_tags: ['mexico'], meeting_modes: ['in_person'] },
    es_online: {
      language: 'en', country: 'ES', calendar: 'madrid',
      meeting_modes: ['online'], inventory_tags: ['espana'],
    },
    building: { language: 'es', inventory_tags: ['mexico'], meeting_modes: ['in_person'] },
    fractional: { language: 'es', inventory_tags: ['fractional'], meeting_modes: ['in_person'] },
  };
  for (const [playbook, knobs] of Object.entries(playbooks)) {
    await ok('assistant_config.create', { playbook, knobs, activation: 'replace' });
  }
}

type HomeInput = {
  ref: string;
  name: string;
  tags: string[];
  price: number;
  neighborhood: string;
  kind?: 'house' | 'building' | 'unit';
  subtype?: string;
  parentId?: string;
  currency?: 'MXN' | 'EUR';
};

async function home(w: World, input: HomeInput): Promise<string> {
  const res = await w.command('property.upsert', {
    ref_source: 'inventario',
    ref_id: input.ref,
    kind: input.kind ?? 'house',
    ...(input.subtype === undefined ? {} : { subtype: input.subtype }),
    ...(input.parentId === undefined ? {} : { parent_id: input.parentId }),
    name: input.name,
    active: true,
    tags: input.tags,
    location: {
      state: 'Ciudad de México',
      city: 'Ciudad de México',
      neighborhood: input.neighborhood,
      address: 'Calle Olivos 14',
    },
    financials: { operations: [{ type: 'sale', price: input.price, currency: input.currency ?? 'MXN' }] },
  });
  if (res.status !== 200) throw new Error(`property.upsert failed: ${JSON.stringify(res.body)}`);
  return res.body.property_id as string;
}

async function ingest(w: World, body: Json, key?: string) {
  return w.command('lead.ingest', {
    source: 'api',
    ref_source: 'form',
    ref_id: body.ref_id ?? newId(),
    ...body,
  }, key === undefined ? {} : { 'Idempotency-Key': key });
}

async function write(w: World, leadId: string, text: string) {
  return w.command('message.receive', {
    lead_id: leadId,
    body: text,
    channel: 'chat',
    ref_source: 'chat',
    ref_id: newId(),
  });
}

function deliveries(w: World): Json[] {
  return w.listener.state.accepted
    .filter((delivery) => delivery.envelope.type === DELIVERY)
    .map((delivery) => delivery.envelope.data as Json);
}

function bodiesTo(w: World, leadId: string): string[] {
  return deliveries(w).filter((data) => data.lead_id === leadId).map((data) => String(data.body));
}

describe('host scenario: one account, four agents, driven from outside', () => {
  it('1 Mexico Spanish: form, signed first message, booked visit, retry-safe ingest', async () => {
    const notes = { offered: [] as string[] };
    const brain: Brain = ({ lead, first, result }) => {
      if (first) return { text: 'Hola, gracias por escribirnos. ¿Qué te gustaría saber de la casa?' };
      const found = result('find_slots');
      const booked = result('book_appointment');
      if (/^\s*s[ií](?=\W|$)/i.test(lead)) {
        if (booked !== undefined) return { text: 'Listo, tu visita quedó agendada.' };
        if (found === undefined) return { call: 'find_slots', input: {} };
        notes.offered = (found.slots as Json[]).map((slot) => slot.starts_at);
        return { call: 'book_appointment', input: { requested_at: localInput(notes.offered[0]!, MX) } };
      }
      if (found === undefined) return { call: 'find_slots', input: {} };
      const labels = (found.slots as Json[]).map((slot) => slot.label);
      notes.offered = (found.slots as Json[]).map((slot) => slot.starts_at);
      return { text: `Tengo estos horarios: ${labels.join(', ')}. ¿Cuál te acomoda?` };
    };
    const w = await openWorld(nextAt(MX, 'Tue', '11:00'), brain);
    try {
      await setupAccount(w);
      const homeId = await home(w, {
        ref: 'casa-olivos', name: 'Casa Los Olivos', tags: ['mexico'], price: 4850000, neighborhood: 'Coyoacán',
      });

      const form = {
        name: 'Ana Ruiz', contacts: [{ kind: 'phone', value: '+525512345678' }],
        playbook: 'mx_sales', language: 'es', lead_waiting: true,
        property: { ref_source: 'inventario', ref_id: 'casa-olivos' },
        ref_id: 'form-991', context: 'Vio la casa en el anuncio de la página.',
        qualification: { budget_min: 4000000, budget_max: 5000000, currency: 'MXN', zone: 'Coyoacán' },
      };
      const first = await ingest(w, form, 'form-991');
      expect(first.status).toBe(200);
      const leadId = first.body.lead_id as string;
      expect(first.body.created).toBe(true);
      expect(JSON.stringify((await w.query('lead.get', { lead_id: leadId })).body)).toContain('Coyoacán');
      await w.settle();

      const ingested = w.listener.state.accepted.find((d) => d.envelope.type === 'temari.lead.ingested.v1');
      expect(ingested?.verified).toBe(true);
      expect(ingested?.envelope.data).toMatchObject({ lead_id: leadId, lead_waiting: true });

      const greeting = deliveries(w).find((data) => data.lead_id === leadId);
      expect(greeting?.body).toMatch(/gracias|qué|casa/i);
      expect(w.seen.find((s) => s.lead === FIRST_CONTACT)?.english).toBe(false);
      const accepted = w.listener.state.accepted.find((d) => d.envelope.type === DELIVERY);
      expect(accepted?.verified).toBe(true);

      // Retry: same key and body replays the same lead; same key with another body is a conflict.
      const retry = await ingest(w, form, 'form-991');
      expect(retry.body.lead_id).toBe(leadId);
      const conflict = await ingest(w, { ...form, name: 'Otra Persona' }, 'form-991');
      expect(conflict.status).toBe(409);

      const later = await write(w, leadId, 'Hola, ¿podría visitar la casa?');
      expect(later.status).toBe(200);
      await w.settle();
      await write(w, leadId, 'Sí, el primero me sirve.');
      await w.settle();

      const booking = w.listener.state.accepted.find((d) => d.envelope.type === 'temari.appointment.booked.v1');
      expect(booking?.verified).toBe(true);
      expect(booking?.envelope.data).toMatchObject({ lead_id: leadId, property_id: homeId, mode: 'in_person' });
      expect(new Date(booking?.envelope.data.starts_at).getTime())
        .toBe(new Date(notes.offered[0]!).getTime());
      expect(bodiesTo(w, leadId).at(-1)).toMatch(/agendada/);
      expect(await w.db.select().from(schema.leads)).toHaveLength(1);
      expect(w.listener.state.refused).toBe(0);
    } finally {
      await w.close();
    }
  }, 30_000);

  it('2 Spain English at 23:00 Madrid: first message at once, online meeting, link, reminder', async () => {
    const notes = { offered: [] as string[] };
    const brain: Brain = ({ lead, first, english, result }) => {
      if (first) {
        return { text: english
          ? 'Hi, I am the AI assistant of Inmobiliaria Norte. Would you like a video call about our homes in Spain?'
          : 'Hola, soy el asistente de Inmobiliaria Norte.' };
      }
      if (/^\s*yes\b/i.test(lead)) {
        if (result('book_appointment') !== undefined) return { text: 'Done, the video call is booked.' };
        if (result('find_slots') === undefined) return { call: 'find_slots', input: {} };
        notes.offered = (result('find_slots')!.slots as Json[]).map((slot) => slot.starts_at);
        return { call: 'book_appointment', input: { requested_at: localInput(notes.offered[0]!, MADRID) } };
      }
      const found = result('find_slots');
      if (found === undefined) return { call: 'find_slots', input: {} };
      notes.offered = (found.slots as Json[]).map((slot) => slot.starts_at);
      return { text: `Tomorrow I have: ${(found.slots as Json[]).map((slot) => slot.label).join(', ')}. Which one?` };
    };
    const w = await openWorld(nextAt(MADRID, 'Tue', '23:00'), brain);
    try {
      await setupAccount(w);
      await home(w, {
        ref: 'piso-gran-via', name: 'Piso Gran Vía 45', tags: ['espana'], price: 320000,
        neighborhood: 'Chamberí', currency: 'EUR',
      });
      const created = await ingest(w, {
        name: 'Tom Hale', contacts: [{ kind: 'phone', value: '+34611222333' }],
        playbook: 'es_online', language: 'en', ref_id: 'form-es-7',
      }, 'form-es-7');
      const leadId = created.body.lead_id as string;
      await w.settle();

      // First message is due at once: the 23:00 hour is not a gate for an agent without quiet hours.
      expect(bodiesTo(w, leadId)).toHaveLength(1);
      expect(w.seen.find((s) => s.lead === FIRST_CONTACT)?.english).toBe(true);

      await write(w, leadId, 'Can we do a video call tomorrow?');
      await w.settle();
      expect(bodiesTo(w, leadId).at(-1)).toMatch(/Tomorrow/);
      await write(w, leadId, 'Yes, the first one works.');
      await w.settle();

      const booking = w.listener.state.accepted.find((d) => d.envelope.type === 'temari.appointment.booked.v1');
      expect(booking?.verified).toBe(true);
      const booked = booking?.envelope.data as Json;
      expect(booked).toMatchObject({ lead_id: leadId, mode: 'online', calendar: 'madrid' });
      expect(booked.property_id ?? null).toBeNull();
      expect(new Date(booked.starts_at).getTime()).toBe(new Date(notes.offered[0]!).getTime());

      // The host sets the link; the model never writes one.
      const link = 'https://meet.example.test/room-42';
      const update = await w.command('appointment.update', {
        activity_id: booked.activity_id, mode: 'online', meeting_url: link,
      });
      expect(update.status).toBe(200);
      await w.settle();

      // Only the 2-hour reminder is still ahead of the 23:00 chat; it carries the link and Madrid time.
      const starts = new Date(booked.starts_at);
      w.setNow(new Date(starts.getTime() - 2 * 3_600_000));
      await dueVisitReminders(w.db);
      await w.settle();
      const reminder = bodiesTo(w, leadId).at(-1) ?? '';
      const madridHour = new Intl.DateTimeFormat('en-GB', { timeZone: MADRID, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).format(starts);
      expect(reminder).toContain(link);
      expect(reminder).toContain(madridHour);
      expect(w.listener.state.refused).toBe(0);
    } finally {
      await w.close();
    }
  }, 30_000);

  it('3 building: only its units, never another home, even by exact name and id', async () => {
    const notes = { searched: [] as string[], otherId: '' };
    const brain: Brain = ({ lead, first, result }) => {
      if (first) return { text: 'Hola, con gusto. ¿Qué departamento te interesa?' };
      if (/otra casa|Casa Los Olivos/i.test(lead)) {
        if (result('book_appointment') !== undefined) return { text: 'Esa casa no está en este edificio.' };
        return { call: 'book_appointment', input: { requested_at: '2027-01-02T11:00', property_id: notes.otherId } };
      }
      const found = result('property_search');
      if (found === undefined) return { call: 'property_search', input: {} };
      const items = found.items as Json[];
      notes.searched.push(...items.map((item) => item.id));
      return { text: `Tengo ${items.map((item) => item.name).join(' y ')}.` };
    };
    const w = await openWorld(nextAt(MX, 'Tue', '11:00'), brain);
    try {
      await setupAccount(w);
      const building = await home(w, {
        ref: 'edificio-alamo', name: 'Edificio Álamo', kind: 'building', tags: ['mexico'], price: 3200000, neighborhood: 'Narvarte',
      });
      const unitA = await home(w, {
        ref: 'alamo-101', name: 'Departamento Álamo 101', kind: 'unit', subtype: 'apartment', parentId: building,
        tags: ['mexico'], price: 3200000, neighborhood: 'Narvarte',
      });
      const unitB = await home(w, {
        ref: 'alamo-202', name: 'Departamento Álamo 202', kind: 'unit', subtype: 'apartment', parentId: building,
        tags: ['mexico'], price: 3350000, neighborhood: 'Narvarte',
      });
      notes.otherId = await home(w, {
        ref: 'casa-olivos', name: 'Casa Los Olivos', tags: ['mexico'], price: 4850000, neighborhood: 'Coyoacán',
      });
      const created = await ingest(w, {
        name: 'Ana Ruiz', contacts: [{ kind: 'phone', value: '+525512340003' }],
        playbook: 'building', language: 'es', ref_id: 'bldg-lead-1',
        scope: { property: { ref_source: 'inventario', ref_id: 'edificio-alamo' } },
        property: { ref_source: 'inventario', ref_id: 'edificio-alamo' },
      });
      const leadId = created.body.lead_id as string;
      await w.settle();

      await write(w, leadId, '¿Qué departamentos tienen en el edificio?');
      await w.settle();
      const unitIds = [unitA, unitB, building];
      expect(notes.searched.length).toBeGreaterThan(0);
      for (const id of notes.searched) expect(unitIds).toContain(id);
      expect(bodiesTo(w, leadId).at(-1)).toMatch(/Álamo 101/);
      expect(bodiesTo(w, leadId).at(-1)).not.toMatch(/Casa Los Olivos/);

      await write(w, leadId, 'Mejor quiero visitar Casa Los Olivos el sábado.');
      await w.settle();
      expect(bodiesTo(w, leadId).at(-1)).toMatch(/no está en este edificio/);
      expect(w.listener.state.accepted.some((d) => d.envelope.type === 'temari.appointment.booked.v1')).toBe(false);
    } finally {
      await w.close();
    }
  }, 30_000);

  it('4 fractional: hidden homes never reach any prompt, tool result or message', async () => {
    const brain: Brain = ({ first, result }) => {
      if (first) return { text: 'Hola, con gusto. ¿Qué buscas?' };
      const found = result('property_search');
      if (found === undefined) return { call: 'property_search', input: {} };
      const items = found.items as Json[];
      return { text: items.length === 0
        ? 'Por ahora no tengo casas de tres recámaras.'
        : `Tengo ${items.map((item) => item.name).join(' y ')}.` };
    };
    const w = await openWorld(nextAt(MX, 'Tue', '11:00'), brain);
    try {
      await setupAccount(w);
      await home(w, {
        ref: 'fraccion-robles', name: 'Fracción Robles', tags: ['fractional'], price: 2100000, neighborhood: 'Roma Norte',
      });
      const hiddenId = await home(w, {
        ref: 'casa-olivos', name: 'Casa Los Olivos', tags: ['mexico'], price: 4850000, neighborhood: 'Lomas Verdes',
      });
      const created = await ingest(w, {
        name: 'Beto Soto', contacts: [{ kind: 'phone', value: '+525512340004' }],
        playbook: 'fractional', language: 'es', ref_id: 'frac-lead-1',
      });
      const leadId = created.body.lead_id as string;
      await w.settle();

      await write(w, leadId, 'Busco una casa de tres recámaras, ¿qué tienen?');
      await w.settle();
      // The visible home is shown, so the search itself worked.
      expect(bodiesTo(w, leadId).at(-1)).toMatch(/Fracción Robles/);

      const hiddenMarks = [hiddenId, 'Casa Los Olivos', 'Lomas Verdes', '4850000', '4,850,000', '4.850.000'];
      for (const mark of hiddenMarks) {
        for (const turn of w.seen) expect(turn.prompt).not.toContain(mark);
        for (const body of bodiesTo(w, leadId)) expect(body).not.toContain(mark);
      }
    } finally {
      await w.close();
    }
  }, 30_000);

  it('5 price change mid-chat reaches the next prompt; old price reply never reaches host', async () => {
    const OLD = '4,850,000';
    const NEW = '4,650,000';
    const brain: Brain = ({ lead, first, prompt, result }) => {
      if (first) return { text: 'Hola, con gusto. ¿Qué te gustaría saber?' };
      if (/igual/i.test(lead)) {
        // A model that ignores the change and quotes the old price as current.
        if (prompt.includes(NEW) || prompt.includes('4650000')) return { text: `El precio sigue siendo ${OLD} MXN.` };
        return { call: 'property_get', input: { property_id: notes.homeId } };
      }
      if (result('property_get') === undefined) return { call: 'property_get', input: { property_id: notes.homeId } };
      return { text: 'El precio es de 4,850,000 MXN.' };
    };
    const notes = { homeId: '' };
    const w = await openWorld(nextAt(MX, 'Tue', '11:00'), brain);
    try {
      await setupAccount(w);
      notes.homeId = await home(w, {
        ref: 'casa-olivos', name: 'Casa Los Olivos', tags: ['mexico'], price: 4850000, neighborhood: 'Coyoacán',
      });
      const created = await ingest(w, {
        name: 'Ana Ruiz', contacts: [{ kind: 'phone', value: '+525512340005' }],
        playbook: 'mx_sales', language: 'es', ref_id: 'price-lead-1',
        property: { ref_source: 'inventario', ref_id: 'casa-olivos' },
      });
      const leadId = created.body.lead_id as string;
      await w.settle();
      await write(w, leadId, '¿Cuál es el precio de la casa?');
      await w.settle();
      expect(bodiesTo(w, leadId).at(-1)).toContain(OLD);

      const changed = await home(w, {
        ref: 'casa-olivos', name: 'Casa Los Olivos', tags: ['mexico'], price: 4650000, neighborhood: 'Coyoacán',
      });
      expect(changed).toBe(notes.homeId);
      const before = bodiesTo(w, leadId).length;
      await write(w, leadId, '¿Sigue igual el precio?');
      await w.settle();

      const afterChange = w.seen.filter((turn) => turn.lead === '¿Sigue igual el precio?');
      expect(afterChange.some((turn) => turn.prompt.includes('4650000'))).toBe(true);
      // The bad reply was really produced, so the host's silence below is the guard's doing.
      expect(afterChange.some((turn) => 'text' in turn.step && turn.step.text.includes(OLD))).toBe(true);
      const sent = bodiesTo(w, leadId).slice(before);
      for (const body of sent) expect(body).not.toContain(OLD);
    } finally {
      await w.close();
    }
  }, 30_000);

  it('6 handoff outside hours names the team return; quiet hours hold only the gated first contact', async () => {
    const brain: Brain = ({ lead, first, result }) => {
      if (first) return { text: 'Hola, gracias por escribirnos.' };
      if (/persona/i.test(lead)) {
        if (result('handoff') === undefined) return { call: 'handoff', input: { reason: 'lead asked for a person' } };
        return { text: 'Claro.' };
      }
      return { text: 'Claro, con gusto te ayudo.' };
    };
    const w = await openWorld(nextAt(MX, 'Sat', '22:30'), brain);
    try {
      await setupAccount(w);
      // The gated agent: quiet hours 21:00-09:00 in the account timezone.
      await w.command('assistant_config.create', {
        playbook: 'mx_sales',
        knobs: { language: 'es', inventory_tags: ['mexico'], meeting_modes: ['in_person'], quiet_hours: { start: '21:00', end: '09:00' } },
        activation: 'replace',
      });
      await home(w, { ref: 'casa-olivos', name: 'Casa Los Olivos', tags: ['mexico'], price: 4850000, neighborhood: 'Coyoacán' });
      await home(w, { ref: 'fraccion-robles', name: 'Fracción Robles', tags: ['fractional'], price: 2100000, neighborhood: 'Roma Norte' });
      const gated = (await ingest(w, {
        name: 'Luis Peña', contacts: [{ kind: 'phone', value: '+525512340006' }],
        playbook: 'mx_sales', language: 'es', ref_id: 'quiet-1',
      })).body.lead_id as string;
      const open = (await ingest(w, {
        name: 'Marta Vidal', contacts: [{ kind: 'phone', value: '+525512340007' }],
        playbook: 'fractional', language: 'es', ref_id: 'open-1',
      })).body.lead_id as string;
      await w.settle();

      expect(bodiesTo(w, gated)).toHaveLength(0);
      expect(bodiesTo(w, open)).toHaveLength(1);
      // The held first contact is queued for the window's end: Sunday 09:00 Mexico City.
      const held = await w.db.select().from(schema.outbox).where(eq(schema.outbox.type, 'temari.assistant.due.v1'));
      const heldForGated = held.find((row) => (row.envelope as Json).data?.lead_id === gated);
      expect(heldForGated?.availableAt.toISOString()).toBe(nextAt(MX, 'Sun', '09:00').toISOString());

      // Replies are never held, even inside the quiet window.
      await write(w, gated, '¿Tienen casas en Coyoacán?');
      await w.settle();
      expect(bodiesTo(w, gated)).toHaveLength(1);

      // Outside the calendar hours: the handoff line says when the team is back, in calendar time.
      await write(w, open, 'Quiero hablar con una persona, por favor.');
      await w.settle();
      const handoffLine = bodiesTo(w, open).at(-1) ?? '';
      const monday = nextAt(MX, 'Mon', '09:00');
      const mondayDay = new Intl.DateTimeFormat('es-MX', { timeZone: MX, day: 'numeric' }).format(monday);
      expect(handoffLine).toMatch(/vuelve/);
      expect(handoffLine).toMatch(new RegExp(`\\b${mondayDay}\\b`));
      expect(handoffLine).toMatch(/9:00/);
    } finally {
      await w.close();
    }
  }, 30_000);

  it('7 endpoint down until retries end: failed list shows it; event.retry delivers it', async () => {
    const brain: Brain = ({ first }) => (first ? { text: 'Hola, gracias por escribirnos.' } : { text: 'Claro.' });
    const w = await openWorld(nextAt(MX, 'Tue', '11:00'), brain);
    try {
      await setupAccount(w);
      w.listener.state.down = true;
      const leadId = (await ingest(w, {
        name: 'Carla Mena', contacts: [{ kind: 'phone', value: '+525512340008' }],
        playbook: 'mx_sales', language: 'es', ref_id: 'retry-1', lead_waiting: true,
      })).body.lead_id as string;

      // Each attempt needs its backoff to pass; the test brings the database clock forward for it.
      let failed: Json[] = [];
      for (let attempt = 0; attempt < 40 && failed.length === 0; attempt += 1) {
        await retryWindowsOpen(w.db);
        await w.settle();
        failed = (await w.query('event.failed_list', {})).body.items as Json[];
      }
      expect(w.listener.state.refused).toBeGreaterThanOrEqual(20);
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({
        type: 'temari.webhook.delivery_requested.v1',
        lane: expect.stringMatching(/^webhook:/),
      });
      expect(failed[0]!.last_error).toContain('503');
      expect(bodiesTo(w, leadId)).toHaveLength(0);

      w.listener.state.down = false;
      const retried = await w.command('event.retry', { event_id: failed[0]!.event_id });
      expect(retried.body).toMatchObject({ retried: true });
      await retryWindowsOpen(w.db);
      await w.settle();
      expect(bodiesTo(w, leadId)).toHaveLength(1);
      expect(w.listener.state.accepted.every((d) => d.verified)).toBe(true);
    } finally {
      await w.close();
    }
  }, 60_000);

  it('8 lead.purge erases the lead and its outbox payloads; other leads intact', async () => {
    const brain: Brain = ({ first }) => (first ? { text: 'Hola, gracias por escribirnos.' } : { text: 'Claro, con gusto te ayudo.' });
    const w = await openWorld(nextAt(MX, 'Tue', '11:00'), brain);
    try {
      await setupAccount(w);
      const phone = '+525512340009';
      const email = 'purge.ana@example.test';
      const ana = (await ingest(w, {
        name: 'Ana Purga', contacts: [{ kind: 'phone', value: phone }, { kind: 'email', value: email }],
        playbook: 'mx_sales', language: 'es', ref_id: 'purge-1',
      })).body.lead_id as string;
      const beto = (await ingest(w, {
        name: 'Beto Intacto', contacts: [{ kind: 'phone', value: '+525512340010' }],
        playbook: 'mx_sales', language: 'es', ref_id: 'purge-2',
      })).body.lead_id as string;
      await w.settle();
      await write(w, ana, 'Mi número de Ana es el confidencial, quiero la casa de Coyoacán.');
      await w.settle();
      const anaText = 'Mi número de Ana es el confidencial, quiero la casa de Coyoacán.';

      // The sweep below means something only if her rows are in the outbox before the purge.
      const anaRows = async () => (await w.db.select().from(schema.outbox))
        .filter((row) => JSON.stringify(row.envelope).includes(ana)).length;
      expect(await anaRows()).toBeGreaterThan(0);

      const purged = await w.command('lead.purge', { lead_id: ana });
      expect(purged.body).toMatchObject({ purged: true });

      const gone = await w.query('lead.get', { lead_id: ana });
      expect(gone.status).toBe(404);
      expect(gone.body).toMatchObject({ error: 'not_found' });
      expect(await w.db.select().from(schema.leads).where(eq(schema.leads.id, ana))).toHaveLength(0);
      expect(await w.db.select().from(schema.leadContacts).where(eq(schema.leadContacts.leadId, ana))).toHaveLength(0);

      // Every table that carries a lead_id holds no row for her.
      const tables = await w.db.execute(sql`select table_name from information_schema.columns
        where column_name = 'lead_id' and table_schema = 'public'`) as unknown as { rows: Array<{ table_name: string }> };
      for (const { table_name } of tables.rows) {
        const count = await w.db.execute(sql.raw(`select count(*)::int as n from "${table_name}" where lead_id = '${ana}'`)) as unknown as { rows: Array<{ n: number }> };
        expect(count.rows[0]?.n, table_name).toBe(0);
      }
      const outbox = JSON.stringify(await w.db.select().from(schema.outbox));
      expect(outbox).not.toContain(phone);
      expect(outbox).not.toContain(email);
      expect(outbox).not.toContain(anaText);
      expect(await anaRows()).toBe(0);
      // Her replies are sent to her own conversation; the same words in Beto's rows are his.
      for (const row of await w.db.select().from(schema.outbox)) {
        const payload = JSON.stringify(row.envelope);
        if (payload.includes('Claro, con gusto te ayudo.') || payload.includes('Hola, gracias por escribirnos.')) {
          expect(payload, row.type).not.toContain(ana);
        }
      }

      const intact = await w.query('lead.get', { lead_id: beto });
      expect(intact.status).toBe(200);
      expect(bodiesTo(w, beto)).toHaveLength(1);
    } finally {
      await w.close();
    }
  }, 30_000);
});
