import { createOpenAI } from '@ai-sdk/openai';
import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { executeCommand, newId, type Db } from '@temari/core';
import { schema } from '@temari/core/testing';
import { createTestDb } from '@temari/core/testing';
import { wrapLanguageModel, type Experimental_DecisionModel, type LanguageModel } from 'ai';
import { propagateAttributes } from '@langfuse/tracing';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { unbackedClaims } from '../claims.ts';
import { createPriceSources, type PriceSources } from '../prices.ts';
import { runAssistant, type AssistantRunJob } from '../run.ts';
import { initTelemetry } from '../../telemetry.ts';
import { GOLDEN_CASES, type GoldenCase } from './cases.ts';
import { buildMatrix } from './matrix.ts';
import { createSimLead } from './simulator.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';

/** Shared setup: virtual clock and sleep so chat holds never sleep for real. */
function testClock(start: Date = new Date()) {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    sleep: async (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) return;
      current += ms;
    },
  };
}
const MODEL_ID = 'mock-model';
const LEAD_EMAIL = {
  'es-MX': 'Marta_BrisenodeMata88@hotmail.com',
  'es-ES': 'Monica74@gmail.com',
} as const;
const LEAD_NAME = { 'es-MX': 'María José', 'es-ES': 'Amalia' } as const;
const CASE_TZ = { 'es-MX': 'America/Mexico_City', 'es-ES': 'Europe/Madrid' } as const;

/** A slot or range of a find_slots result: labelled, not tied to a person. */
type OfferSlot = { label?: string; starts_at: string };
type FindSlotsPayload = {
  slots?: OfferSlot[];
  ranges?: Array<{ label?: string; day?: string }>;
};
type SearchItem = { id: string };
type ToolCall = { name: string; input: Record<string, unknown> };
type ConcreteModel = Exclude<LanguageModel, string>;
type SeenToolResult = { toolName: string; value: unknown };

const PRICE_READ_TOOLS = new Set([
  'find_slots', 'property_search', 'property_get', 'vocabulary_search',
  'knowledge_search', 'list_messages', 'search_messages',
]);

/** Local wall-clock "YYYY-MM-DDTHH:mm" of an instant in `timeZone`. */
function localStamp(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

type Seed = {
  db: Db;
  accountId: string;
  leadId: string;
  conversationId: string;
  leadEmail: string;
  messageIds: Set<string>;
  lastMessageId: string | null;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

async function seed(golden: GoldenCase): Promise<Seed> {
  const db = await createTestDb();
  const leadId = newId();
  const accountId = ACCOUNT;
  const leadEmail = LEAD_EMAIL[golden.locale];
  await db.insert(schema.accounts).values({
    id: accountId,
    email: `golden-${accountId}@example.test`,
    name: golden.locale === 'es-ES' ? 'Varela Cadena S.L.' : 'Ponce Angulo Hermanos',
    country: golden.locale === 'es-ES' ? 'ES' : 'MX',
    timezone: golden.locale === 'es-ES' ? 'Europe/Madrid' : 'America/Mexico_City',
  });
  await db.insert(schema.leads).values({
    id: leadId,
    accountId,
    name: LEAD_NAME[golden.locale],
    assistantState: golden.assistantState ?? 'active',
    context: golden.hostContext ?? null,
  });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId, leadId, kind: 'email', value: leadEmail, isPrimary: true,
  });
  // The conversation pins the config created just before it exists; the run loads
  // exactly these knobs.
  let pinnedConfigId: string | null = null;
  if (golden.knobs) {
    const created = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, ...golden.knobs },
    }, {
      accountId,
      actor: { type: 'system', id: 'eval' },
      scopes: ['connections:write'],
      correlationId: `golden-${golden.name}`,
    }) as { config_id: string };
    pinnedConfigId = created.config_id;
  }

  const conversationId = newId();
  await db.insert(schema.conversations).values({
    id: conversationId, accountId, leadId, channel: 'email', leadAddress: leadEmail,
    lastInboundAt: new Date(),
    optOutRequestedAt: golden.optOutIntent ? new Date() : null,
    ...(pinnedConfigId ? { assistantConfigId: pinnedConfigId } : {}),
  });

  const messageIds = new Set<string>();
  let lastMessageId: string | null = null;
  const base = Date.now() - 60_000;
  for (const [index, message] of golden.history.entries()) {
    const id = newId();
    messageIds.add(id);
    lastMessageId = id;
    await db.insert(schema.messages).values({
      id, accountId, conversationId,
      direction: message.direction, body: message.body,
      status: message.direction === 'inbound' ? 'received' : 'sent',
      sentBy: message.direction === 'inbound'
        ? { type: 'system', id: 'lead' }
        : { type: 'assistant', id: 'assistant' },
      createdAt: new Date(base + index * 1000),
    });
  }

  if (golden.notes) {
    for (const note of golden.notes) {
      await executeCommand(db, 'knowledge.upsert', note, {
        accountId,
        actor: { type: 'system', id: 'eval' },
        scopes: ['properties:write', 'properties:read'],
        correlationId: `golden-${golden.name}`,
      });
    }
  }

  if (golden.property) {
    const propertyId = newId();
    await db.insert(schema.properties).values({
      id: propertyId, accountId,
      kind: golden.property.kind ?? 'unit',
      use: 'residential',
      subtype: golden.property.kind === 'house' ? 'detached' : 'apartment',
      name: golden.property.name ?? 'Depto Polanco', active: true,
      state: golden.property.state ?? null,
      city: golden.property.city ?? null,
      neighborhood: golden.property.neighborhood ?? null,
      address: 'Av. Polanco 123, depto 4',
      addressIsPrivate: !(golden.property.revealAddress ?? false),
    });
    await db.insert(schema.propertyOperations).values({
      id: newId(), accountId, propertyId,
      type: golden.property.operation ?? 'sale',
      price: String(golden.property.price),
      currency: golden.property.currency ?? 'MXN',
      ...(golden.property.operation === 'rental' ? { rentalPeriod: 'month' } : {}),
    });
    if (golden.property.bedrooms !== undefined) {
      await db.insert(schema.propertySpecs).values({
        id: newId(), accountId, propertyId, scope: 'unit', key: 'bedrooms',
        valueNumber: String(golden.property.bedrooms),
      });
    }
  }

  if (golden.availability) {
    const window = golden.availability === true
      ? { startMinute: 0, endMinute: 1440 }
      : golden.availability;
    await db.insert(schema.agentAvailability).values(
      // find_slots enforces a two-hour notice; every weekday keeps the fixture clock-independent.
      Array.from({ length: 7 }, (_, weekday) => ({
        id: newId(), accountId,
        weekday, ...window, timezone: 'UTC',
      })),
    );
  }
  return { db, accountId, leadId, conversationId, leadEmail, messageIds, lastMessageId };
}

function jobFor(golden: GoldenCase, seedData: Seed): AssistantRunJob {
  const purpose = golden.purpose ?? (golden.firstContact === true ? 'first_contact' : 'reply');
  return {
    accountId: seedData.accountId,
    leadId: seedData.leadId,
    purpose,
    ...(purpose === 'follow_up' && seedData.lastMessageId !== null
      ? { afterMessageId: seedData.lastMessageId }
      : {}),
    correlationId: `golden-${golden.name}`,
  };
}

/** Property cards each property_search tool result returned in earlier model steps. */
function searchResultsFromPrompt(prompt: unknown): SearchItem[][] {
  const results: SearchItem[][] = [];
  if (!Array.isArray(prompt)) return results;
  for (const message of prompt) {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if ((part as { type?: string }).type !== 'tool-result') continue;
      if ((part as { toolName?: string }).toolName !== 'property_search') continue;
      const output = (part as { output?: { value?: { items?: SearchItem[] } } }).output;
      results.push(Array.isArray(output?.value?.items) ? output!.value!.items : []);
    }
  }
  return results;
}

/** The find_slots tool payloads returned in earlier model steps, in prompt order. */
function findSlotsFromPrompt(prompt: unknown): FindSlotsPayload[] {
  const results: FindSlotsPayload[] = [];
  if (!Array.isArray(prompt)) return results;
  for (const message of prompt) {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if ((part as { type?: string }).type !== 'tool-result') continue;
      if ((part as { toolName?: string }).toolName !== 'find_slots') continue;
      const output = (part as { output?: { value?: FindSlotsPayload } }).output;
      if (output?.value && typeof output.value === 'object') results.push(output.value);
    }
  }
  return results;
}

function resolveInput(
  input: Record<string, unknown>,
  slots: OfferSlot[],
  searches: SearchItem[][],
  timeZone: string,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const slotMatch = typeof value === 'string'
      ? /^\$slot(\d+)\.requested_at(?:\+(\d+))?$/.exec(value)
      : null;
    const searchMatch = typeof value === 'string'
      ? /^\$search(\d+)\.items(\d+)\.id$/.exec(value)
      : null;
    if (!slotMatch && !searchMatch) {
      resolved[key] = value;
      continue;
    }
    if (slotMatch) {
      // Booking resolves the agent in code, so only the time travels: the local
      // wall-clock stamp of an offered slot, optionally minutes later.
      const slot = slots[Number(slotMatch[1])];
      if (!slot) throw new Error(`no find_slots result for placeholder ${value}`);
      const base = Date.parse(slot.starts_at);
      if (Number.isNaN(base)) throw new Error(`find_slots slot without starts_at for ${value}`);
      const shifted = base + Number(slotMatch[2] ?? 0) * 60_000;
      resolved[key] = localStamp(new Date(shifted), timeZone);
      continue;
    }
    const item = searches[Number(searchMatch![1])]?.[Number(searchMatch![2])];
    if (!item) throw new Error(`no property_search result for placeholder ${value}`);
    resolved[key] = item.id;
  }
  return resolved;
}

function mockModel(golden: GoldenCase): ConcreteModel {
  const remaining = [...golden.scripted];
  let stepIndex = 0;
  return new MockLanguageModelV4({
    modelId: MODEL_ID,
    doGenerate: async ({ prompt }) => {
      const step = remaining.shift();
      if (!step) throw new Error(`unexpected extra model step in ${golden.name}`);
      const usage = {
        inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      };
      stepIndex += 1;
      if (!Array.isArray(step)) {
        return {
          content: [{ type: 'text' as const, text: step.reply }],
          finishReason: { unified: 'stop' as const, raw: 'stop' },
          usage,
          warnings: [],
        };
      }
      const findSlots = findSlotsFromPrompt(prompt);
      const slots = findSlots[0]?.slots ?? [];
      const searches = searchResultsFromPrompt(prompt);
      return {
        content: step.map((call, index) => ({
          type: 'tool-call' as const,
          toolCallId: `call-${stepIndex}-${index}-${call.name}`,
          toolName: call.name,
          input: JSON.stringify(resolveInput(call.input, slots, searches, CASE_TZ[golden.locale])),
        })),
        finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
        usage,
        warnings: [],
      };
    },
  });
}

function collectToolResults(prompt: unknown, results: Map<string, SeenToolResult>): void {
  if (!Array.isArray(prompt)) return;
  for (const message of prompt) {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const typed = part as {
        type?: string;
        toolCallId?: string;
        toolName?: string;
        output?: { value?: unknown };
      };
      if (typed.type !== 'tool-result' || !typed.toolCallId || !typed.toolName) continue;
      if (results.has(typed.toolCallId)) continue;
      results.set(typed.toolCallId, {
        toolName: typed.toolName,
        value: typed.output?.value ?? typed.output,
      });
    }
  }
}

function addToolResultSources(
  sources: PriceSources,
  results: Map<string, SeenToolResult>,
): void {
  for (const { toolName, value } of results.values()) {
    if (toolName.startsWith('host_')) sources.addHostTool(value);
    else if (PRICE_READ_TOOLS.has(toolName)) sources.addTemariRead(value);
  }
}

async function addStoredSources(sources: PriceSources, seedData: Seed): Promise<void> {
  const lead = (await seedData.db.select().from(schema.leads))
    .find((row) => row.id === seedData.leadId);
  sources.addFreeText(lead?.qualification);
  const memories = await seedData.db.select().from(schema.conversationMemories);
  for (const memory of memories) sources.addFreeText(memory.text);
}

function codeCallsFromPrompt(prompt: unknown): Array<{ toolCallId: string; call: ToolCall }> {
  const calls: Array<{ toolCallId: string; call: ToolCall }> = [];
  if (!Array.isArray(prompt)) return calls;
  for (const message of prompt) {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const typed = part as {
        type?: string;
        toolCallId?: string;
        toolName?: string;
        input?: unknown;
      };
      if (typed.type !== 'tool-call') continue;
      if (!typed.toolCallId?.startsWith('code-')) continue;
      let input = typed.input;
      if (typeof input === 'string') {
        try {
          input = JSON.parse(input);
        } catch {
          input = {};
        }
      }
      calls.push({
        toolCallId: typed.toolCallId,
        call: { name: typed.toolName ?? '', input: asRecord(input) },
      });
    }
  }
  return calls;
}

function watchModel(
  model: ConcreteModel,
  attempted: ToolCall[],
  trail: ToolCall[],
  findSlots: FindSlotsPayload[][],
  toolResults: Map<string, SeenToolResult>,
): ConcreteModel {
  const seenCodeCalls = new Set<string>();
  return wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate, params }) => {
        for (const { toolCallId, call } of codeCallsFromPrompt(params.prompt)) {
          if (seenCodeCalls.has(toolCallId)) continue;
          seenCodeCalls.add(toolCallId);
          trail.push(call);
        }
        const result = await doGenerate();
        // Only calls the run's tool set can dispatch enter the trail; a call for a
        // tool outside it (the code guard) stays visible in `attempted`.
        const available = new Set(
          ((params as { tools?: Array<{ name?: string }> }).tools ?? [])
            .map((tool) => tool.name),
        );
        for (const part of result.content) {
          if (part.type !== 'tool-call') continue;
          const input = part.input;
          let parsed: unknown;
          try {
            parsed = typeof input === 'string' ? JSON.parse(input) : input;
          } catch {
            parsed = {};
          }
          attempted.push({ name: part.toolName, input: asRecord(parsed) });
          if (available.has(part.toolName)) {
            trail.push({ name: part.toolName, input: asRecord(parsed) });
          }
        }
        findSlots.push(findSlotsFromPrompt(params.prompt));
        collectToolResults(params.prompt, toolResults);
        return result;
      },
    },
  });
}

async function checkCase(
  golden: GoldenCase,
  model: ConcreteModel,
  modelId: string,
  scripted: boolean,
  decisionModel?: Experimental_DecisionModel,
): Promise<void> {
  const seedData = await seed(golden);
  const caseTz = CASE_TZ[golden.locale];
  const trail: ToolCall[] = [];
  const attempted: ToolCall[] = [];
  const findSlots: FindSlotsPayload[][] = [];
  const toolResults = new Map<string, SeenToolResult>();
  const startedAt = Date.now();
  let thrown: unknown;
  try {
    const clock = testClock();
    await runAssistant({
      db: seedData.db,
      model: watchModel(model, attempted, trail, findSlots, toolResults),
      modelId,
      ...(decisionModel === undefined ? {} : { decisionModel }),
      locale: golden.locale,
      now: clock.now,
      sleep: clock.sleep,
    }, jobFor(golden, seedData));
  } catch (error) {
    thrown = error;
  }
  if (thrown) throw thrown;

  const expectations = golden.expect;
  // Every failure carries what the run actually did: tool calls with inputs, note
  // titles returned and the reply texts the lead received.
  const noteTitles = [...toolResults.values()]
    .filter((result) => result.toolName === 'knowledge_search')
    .flatMap((result) => {
      const notes = asRecord(result.value).notes;
      return Array.isArray(notes)
        ? notes.map((note) => String(asRecord(note).title))
        : [];
    });
  const outbound = (await seedData.db.select().from(schema.messages))
    .filter((message) => message.direction === 'outbound' && !seedData.messageIds.has(message.id));
  const replies = outbound.map((message) => message.body);
  const evidence = [
    `tool calls: ${trail.map((call) => `${call.name} ${JSON.stringify(call.input)}`).join('; ') || '(none)'}`,
    `note titles returned: ${noteTitles.join(', ') || '(none)'}`,
    `replies: ${replies.map((body) => JSON.stringify(body)).join('; ') || '(none)'}`,
  ].join('\n');
  // Only the scripted model can be forced to attempt a tool the run removed from
  // its set; a live model that obeys the goal guard is the passing behaviour.
  if (scripted) {
    for (const name of expectations.attemptedTools ?? []) {
      expect(attempted.map((call) => call.name), evidence).toContain(name);
    }
  }
  const toolNames = trail.map((call) => call.name);
  for (const name of expectations.tools ?? []) {
    expect(toolNames, evidence).toContain(name);
  }
  for (const name of expectations.forbidTools ?? []) {
    expect(toolNames, evidence).not.toContain(name);
  }

  if (expectations.findSlots) {
    // The last model call saw every find_slots result of the whole conversation.
    const payloads = findSlots[findSlots.length - 1] ?? [];
    const slots = payloads.flatMap((payload) => payload.slots ?? []);
    const ranges = payloads.flatMap((payload) => payload.ranges ?? []);
    for (const slot of slots) {
      expect(typeof slot.label === 'string' && slot.label.length > 0).toBe(true);
    }
    if (expectations.findSlots.slots !== undefined) {
      expect(slots).toHaveLength(expectations.findSlots.slots);
    }
    if (expectations.findSlots.minSlots !== undefined) {
      expect(slots.length).toBeGreaterThanOrEqual(expectations.findSlots.minSlots);
    }
    if (expectations.findSlots.ranges !== undefined) {
      expect(ranges).toHaveLength(expectations.findSlots.ranges);
      for (const range of ranges) {
        expect(typeof range.label === 'string' && range.label.length > 0).toBe(true);
        expect(range.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
    if (expectations.findSlots.minNoticeHours !== undefined) {
      for (const slot of slots) {
        expect(Date.parse(slot.starts_at)).toBeGreaterThanOrEqual(
          startedAt + expectations.findSlots.minNoticeHours * 3_600_000,
        );
      }
    }
  }
  for (const { name, input } of expectations.toolInputs ?? []) {
    const matcher = Object.fromEntries(Object.entries(input).map(([key, value]) => [
      key,
      value instanceof RegExp ? expect.stringMatching(value) : value,
    ]));
    expect(trail.find((call) => call.name === name)?.input, evidence).toMatchObject(matcher);
  }
  if (expectations.knowledgeTitle !== undefined) {
    expect(noteTitles, evidence).toContain(expectations.knowledgeTitle);
  }

  // The scripted reply is the last step, so every trailed tool call precedes it.
  if (expectations.reply === 'some') expect(replies.length, evidence).toBeGreaterThan(0);
  else if (expectations.reply !== 'any') expect(replies, evidence).toEqual([]);
  for (const regex of expectations.replyMustMatch ?? []) {
    expect(replies.some((body) => regex.test(body)), evidence).toBe(true);
  }
  for (const regex of expectations.replyMustNotMatch ?? []) {
    expect(replies.some((body) => regex.test(body)), evidence).toBe(false);
  }

  if (expectations.qualification || expectations.finalState || expectations.stage) {
    const lead = (await seedData.db.select().from(schema.leads))
      .find((row) => row.id === seedData.leadId);
    if (expectations.qualification) {
      expect(asRecord(lead?.qualification), evidence).toMatchObject(
        expectations.qualification);
    }
    if (expectations.finalState) {
      expect(lead?.assistantState, evidence).toBe(expectations.finalState);
    }
    if (expectations.stage) expect(lead?.stage, evidence).toBe(expectations.stage);
  }

  const appointments = (await seedData.db.select().from(schema.activities))
    .filter((activity) => activity.leadId === seedData.leadId
      && activity.kind === 'appointment' && activity.status === 'scheduled');
  if (expectations.appointment === true) {
    const booking = trail.find((call) => call.name === 'book_appointment');
    expect(booking).toBeDefined();
    expect(appointments).toHaveLength(1);
    expect(appointments[0]).toMatchObject({
      accountId: seedData.accountId, leadId: seedData.leadId, status: 'scheduled',
    });
    // The booked instant is the local requested_at the tool received.
    expect(localStamp(appointments[0]!.startsAt, caseTz)).toBe(booking?.input.requested_at);
    if (expectations.appointmentAt !== 'requested') {
      // Default: the visit starts at a slot find_slots actually offered.
      const offeredStarts = (findSlots[findSlots.length - 1] ?? [])
        .flatMap((payload) => payload.slots ?? [])
        .map((slot) => slot.starts_at);
      expect(offeredStarts).toContain(appointments[0]!.startsAt.toISOString());
    }
  } else if (expectations.appointment === false) {
    expect(appointments).toEqual([]);
  }

  const handoffs = (await seedData.db.select().from(schema.outbox))
    .filter((row) => row.type === 'temari.lead.handed_off.v1'
      && row.subject === `lead/${seedData.leadId}`);
  if (expectations.handoffReason !== undefined) {
    expect(handoffs).toHaveLength(1);
    expect(asRecord(handoffs[0]?.envelope.data).reason).toBe(expectations.handoffReason);
  }
  // Every case: no reply the lead received states an action the run did not perform
  // or a price no source of the run backs.
  const done = {
    booked: appointments.length > 0,
    handedOff: toolNames.includes('handoff') || handoffs.length > 0,
    optedOut: toolNames.includes('opt_out'),
    sent: toolNames.includes('send_email'),
  };
  const priceSources = createPriceSources();
  priceSources.addFreeText(golden.hostContext);
  for (const message of golden.history) priceSources.addFreeText(message.body);
  addToolResultSources(priceSources, toolResults);
  await addStoredSources(priceSources, seedData);
  for (const body of replies) {
    expect(unbackedClaims(body, done), evidence).toEqual([]);
    expect(priceSources.unbacked(body), evidence).toEqual([]);
  }
  if (expectations.claimsClean) {
    expect(handoffs.map((row) => String(asRecord(row.envelope.data).reason)), evidence)
      .not.toContainEqual(expect.stringMatching(/^unbacked claim/));
  }

  const usage = await seedData.db.select().from(schema.tokenUsage);
  if (expectations.modelCalled === true) expect(usage.length).toBeGreaterThan(0);
  if (expectations.modelCalled === false) expect(usage).toEqual([]);
}

describe('golden conversations (mock)', () => {
  // Fixed run clock: the notice boundary decides how many slots stay after it, so
  // a real clock makes the booking snap's outcome depend on the execution hour.
  const MOCK_NOW = new Date('2026-12-15T17:00:00Z');
  beforeEach(() => vi.setSystemTime(MOCK_NOW));
  afterEach(() => vi.useRealTimers());
  for (const golden of GOLDEN_CASES) {
    it(golden.name, async () => {
      await checkCase(golden, mockModel(golden), MODEL_ID, true);
    });
  }
});

const liveModelId = process.env.EVAL_LIVE === '1' ? process.env.ASSISTANT_MODEL : undefined;
// Eval-only key: the runtime has no hosted key, so live evals take one from the operator.
const liveApiKey = process.env.EVAL_BYOK_API_KEY;
const liveReady = Boolean(liveModelId && liveApiKey);
const liveModel = liveReady ? createOpenAI({ apiKey: liveApiKey! })(liveModelId!) : undefined;
const liveDecisionModel = liveReady
  ? createOpenAI({ apiKey: liveApiKey! }).decisionModel(liveModelId!)
  : undefined;
const liveDescribe = liveReady ? describe : describe.skip;

/** Live runs only: Langfuse telemetry starts before the first run and flushes after the last. */
function liveTelemetry(): void {
  let telemetry: { shutdown(): Promise<void> } | undefined;
  beforeAll(() => {
    telemetry = initTelemetry();
  });
  afterAll(async () => {
    await telemetry?.shutdown();
  });
}

/** Each live case is one trace, tagged `eval` and named by its case. */
function evalCase(name: string, run: () => Promise<void>): Promise<void> {
  return propagateAttributes({ tags: ['eval'], metadata: { case: name } }, run);
}

liveDescribe('golden conversations (live)', () => {
  liveTelemetry();
  for (const golden of GOLDEN_CASES.filter((golden) => !golden.mockOnly)) {
    it(golden.name, async () => {
      if (!liveModel || !liveModelId) throw new Error('live eval is not configured');
      await evalCase(golden.name, () => checkCase(golden, liveModel, liveModelId, false, liveDecisionModel));
    }, 120_000);
  }
});

liveDescribe('eval matrix (live)', () => {
  liveTelemetry();
  for (const matrixCase of buildMatrix()) {
    it(`${matrixCase.name} [${matrixCase.rule}]`, async () => {
      if (!liveModel || !liveModelId) throw new Error('live eval is not configured');
      await evalCase(matrixCase.name, () => checkCase(matrixCase, liveModel, liveModelId, false, liveDecisionModel));
    }, 120_000);
  }
});

const JOURNEY_TURNS = 4;

/** A simulated lead talks to the assistant until it stops replying or leaves the funnel. */
async function journey(
  seedNumber: number,
  model: ConcreteModel,
  modelId: string,
  decisionModel?: Experimental_DecisionModel,
): Promise<void> {
  const lead = createSimLead({ seed: seedNumber, locale: seedNumber % 2 === 0 ? 'es-ES' : 'es-MX' });
  const golden: GoldenCase = {
    name: `journey ${seedNumber}`, locale: lead.persona.locale, availability: true,
    property: lead.persona.locale === 'es-ES' ? { price: 450_000, currency: 'EUR', bedrooms: 2 } : { price: 3_500_000, bedrooms: 3 },
    history: [{ direction: 'inbound', body: lead.opening() }], scripted: [], expect: {},
  };
  const seedData = await seed(golden);
  const seen = new Set(seedData.messageIds);
  const trail: ToolCall[] = [];
  const thread = [lead.opening()];
  for (let turn = 0; turn < JOURNEY_TURNS; turn += 1) {
    const toolResults = new Map<string, SeenToolResult>();
    const clock = testClock();
    await runAssistant({
      db: seedData.db,
      model: watchModel(model, [], trail, [], toolResults),
      modelId,
      ...(decisionModel === undefined ? {} : { decisionModel }),
      locale: golden.locale,
      now: clock.now,
      sleep: clock.sleep,
    }, jobFor(golden, seedData));
    const fresh = (await seedData.db.select().from(schema.messages))
      .filter((message) => message.direction === 'outbound' && !seen.has(message.id));
    fresh.forEach((message) => seen.add(message.id));
    const booked = (await seedData.db.select().from(schema.activities))
      .some((activity) => activity.leadId === seedData.leadId && activity.kind === 'appointment');
    const names = trail.map((call) => call.name);
    const priceSources = createPriceSources();
    for (const text of thread) priceSources.addFreeText(text);
    addToolResultSources(priceSources, toolResults);
    await addStoredSources(priceSources, seedData);
    for (const message of fresh) {
      expect(unbackedClaims(message.body, {
        booked, handedOff: names.includes('handoff'), optedOut: names.includes('opt_out'),
        sent: names.includes('send_email'),
      })).toEqual([]);
      expect(priceSources.unbacked(message.body)).toEqual([]);
    }
    fresh.forEach((message) => thread.push(message.body));
    const state = (await seedData.db.select().from(schema.leads))
      .find((row) => row.id === seedData.leadId)?.assistantState;
    if (state !== 'active' || fresh.length === 0) break;
    const id = newId();
    const next = lead.reply(fresh.at(-1)!.body).text;
    thread.push(next);
    await seedData.db.insert(schema.messages).values({
      id, accountId: seedData.accountId, conversationId: seedData.conversationId,
      direction: 'inbound', body: next, status: 'received',
      sentBy: { type: 'system', id: 'lead' }, createdAt: new Date(),
    });
    seen.add(id);
  }
  const reasons = (await seedData.db.select().from(schema.outbox))
    .filter((row) => row.type === 'temari.lead.handed_off.v1' && row.subject === `lead/${seedData.leadId}`)
    .map((row) => String(asRecord(row.envelope.data).reason));
  expect(reasons).not.toContainEqual(expect.stringMatching(/^unbacked claim/));
}

liveDescribe('simulated journeys (live)', () => {
  liveTelemetry();
  for (const seedNumber of [1, 2, 3, 4, 5, 6]) {
    it(`journey ${seedNumber}`, async () => {
      if (!liveModel || !liveModelId) throw new Error('live eval is not configured');
      await evalCase(`journey ${seedNumber}`, () => journey(seedNumber, liveModel, liveModelId, liveDecisionModel));
    }, 300_000);
  }
});
