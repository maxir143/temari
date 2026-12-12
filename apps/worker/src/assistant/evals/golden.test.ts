import { createOpenAI } from '@ai-sdk/openai';
import { newId, type Db } from '@temari/core';
import { schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { wrapLanguageModel, type LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { runAssistant, type AssistantRunJob } from '../run.ts';
import { GOLDEN_CASES, type GoldenCase } from './cases.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000a';
const MODEL_ID = 'mock-model';
const LEAD_EMAIL = {
  'es-MX': 'Marta_BrisenodeMata88@hotmail.com',
  'es-ES': 'Monica74@gmail.com',
} as const;
const LEAD_NAME = { 'es-MX': 'María José', 'es-ES': 'Amalia' } as const;

type Slot = { user_id: string; starts_at: string };
type SearchItem = { id: string };
type ToolCall = { name: string; input: Record<string, unknown> };
type ConcreteModel = Exclude<LanguageModel, string>;

type Seed = {
  db: Db;
  accountId: string;
  leadId: string;
  connectionId: string;
  leadEmail: string;
  messageIds: Set<string>;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

async function seed(golden: GoldenCase): Promise<Seed> {
  const db = await createTestDb();
  const leadId = newId();
  const connectionId = newId();
  const accountId = ACCOUNT;
  const leadEmail = LEAD_EMAIL[golden.locale];
  await db.insert(schema.accounts).values({
    id: accountId,
    name: golden.locale === 'es-ES' ? 'Varela Cadena S.L.' : 'Ponce Angulo Hermanos',
    country: golden.locale === 'es-ES' ? 'ES' : 'MX',
    timezone: golden.locale === 'es-ES' ? 'Europe/Madrid' : 'America/Mexico_City',
  });
  await db.insert(schema.leads).values({
    id: leadId,
    accountId,
    name: LEAD_NAME[golden.locale],
    assistantState: golden.assistantState ?? 'active',
  });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId, leadId, kind: 'email', value: leadEmail, isPrimary: true,
  });
  await db.insert(schema.connections).values({
    id: connectionId, accountId, source: 'api', name: 'Ingesta', status: 'active',
  });
  const conversationId = newId();
  await db.insert(schema.conversations).values({
    id: conversationId, accountId, leadId, channel: 'email', connectionId, leadAddress: leadEmail,
    lastInboundAt: new Date(),
    optOutRequestedAt: golden.optOutIntent ? new Date() : null,
  });

  const messageIds = new Set<string>();
  const base = Date.now() - 60_000;
  for (const [index, message] of golden.history.entries()) {
    const id = newId();
    messageIds.add(id);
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

  if (golden.property) {
    const propertyId = newId();
    await db.insert(schema.properties).values({
      id: propertyId, accountId, kind: 'unit', use: 'residential', subtype: 'apartment',
      name: 'Depto Polanco', status: 'available',
      latitude: 19.43, longitude: -99.19, locationPrecision: 'exact',
      addressPublic: 'Polanco, Ciudad de México',
      addressPrivate: 'Av. Polanco 123, depto 4',
      revealPrivateAddress: golden.property.revealAddress ?? false,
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
    const agentId = newId();
    await db.insert(schema.users).values({ id: agentId, email: `agente-${agentId}@example.com` });
    await db.insert(schema.memberships).values({ accountId, userId: agentId, role: 'agent' });
    await db.insert(schema.agentAvailability).values(
      // find_slots enforces a two-hour notice; every weekday keeps the fixture clock-independent.
      Array.from({ length: 7 }, (_, weekday) => ({
        id: newId(), accountId, userId: agentId,
        weekday, startMinute: 0, endMinute: 1440, timezone: 'UTC',
      })),
    );
  }
  return { db, accountId, leadId, connectionId, leadEmail, messageIds };
}

function jobFor(golden: GoldenCase, seedData: Seed): AssistantRunJob {
  return {
    accountId: seedData.accountId,
    leadId: seedData.leadId,
    purpose: golden.firstContact === true ? 'first_contact' : 'reply',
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

/** Slots the find_slots tool returned in earlier model steps. */
function slotsFromPrompt(prompt: unknown): Slot[] {
  if (!Array.isArray(prompt)) return [];
  for (const message of prompt) {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if ((part as { type?: string }).type !== 'tool-result') continue;
      if ((part as { toolName?: string }).toolName !== 'find_slots') continue;
      const output = (part as { output?: { value?: { slots?: Slot[] } } }).output;
      const slots = output?.value?.slots;
      if (Array.isArray(slots)) return slots;
    }
  }
  return [];
}

function resolveInput(
  input: Record<string, unknown>,
  slots: Slot[],
  searches: SearchItem[][],
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const slotMatch = typeof value === 'string'
      ? /^\$slot(\d+)\.(user_id|starts_at)$/.exec(value)
      : null;
    const searchMatch = typeof value === 'string'
      ? /^\$search(\d+)\.items(\d+)\.id$/.exec(value)
      : null;
    if (!slotMatch && !searchMatch) {
      resolved[key] = value;
      continue;
    }
    if (slotMatch) {
      const slot = slots[Number(slotMatch[1])];
      if (!slot) throw new Error(`no find_slots result for placeholder ${value}`);
      resolved[key] = slotMatch[2] === 'user_id' ? slot.user_id : slot.starts_at;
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
      const slots = slotsFromPrompt(prompt);
      const searches = searchResultsFromPrompt(prompt);
      return {
        content: step.map((call, index) => ({
          type: 'tool-call' as const,
          toolCallId: `call-${stepIndex}-${index}-${call.name}`,
          toolName: call.name,
          input: JSON.stringify(resolveInput(call.input, slots, searches)),
        })),
        finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
        usage,
        warnings: [],
      };
    },
  });
}

function watchModel(model: ConcreteModel, trail: ToolCall[], offered: Slot[][]): ConcreteModel {
  return wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate, params }) => {
        const result = await doGenerate();
        for (const part of result.content) {
          if (part.type !== 'tool-call') continue;
          const input = part.input;
          let parsed: unknown;
          try {
            parsed = typeof input === 'string' ? JSON.parse(input) : input;
          } catch {
            parsed = {};
          }
          trail.push({ name: part.toolName, input: asRecord(parsed) });
        }
        offered.push(slotsFromPrompt(params.prompt));
        return result;
      },
    },
  });
}

async function checkCase(golden: GoldenCase, model: ConcreteModel, modelId: string): Promise<void> {
  const seedData = await seed(golden);
  const trail: ToolCall[] = [];
  const offered: Slot[][] = [];
  let thrown: unknown;
  try {
    await runAssistant({
      db: seedData.db,
      model: watchModel(model, trail, offered),
      modelId,
      locale: golden.locale,
    }, jobFor(golden, seedData));
  } catch (error) {
    thrown = error;
  }
  if (thrown) throw thrown;

  const expectations = golden.expect;
  const toolNames = trail.map((call) => call.name);
  for (const name of expectations.tools ?? []) expect(toolNames).toContain(name);
  for (const name of expectations.forbidTools ?? []) expect(toolNames).not.toContain(name);
  for (const { name, input } of expectations.toolInputs ?? []) {
    expect(trail.find((call) => call.name === name)?.input).toMatchObject(input);
  }

  // The scripted reply is the last step, so every trailed tool call precedes it.
  const outbound = (await seedData.db.select().from(schema.messages))
    .filter((message) => message.direction === 'outbound' && !seedData.messageIds.has(message.id));
  const replies = outbound.map((message) => message.body);
  if (expectations.reply === 'some') expect(replies.length).toBeGreaterThan(0);
  else expect(replies).toEqual([]);
  for (const regex of expectations.replyMustMatch ?? []) {
    expect(replies.some((body) => regex.test(body))).toBe(true);
  }
  for (const regex of expectations.replyMustNotMatch ?? []) {
    expect(replies.some((body) => regex.test(body))).toBe(false);
  }

  if (expectations.qualification || expectations.finalState) {
    const lead = (await seedData.db.select().from(schema.leads))
      .find((row) => row.id === seedData.leadId);
    if (expectations.qualification) {
      expect(asRecord(asRecord(lead?.attributes).qualification)).toMatchObject(
        expectations.qualification);
    }
    if (expectations.finalState) expect(lead?.assistantState).toBe(expectations.finalState);
  }

  const appointments = (await seedData.db.select().from(schema.activities))
    .filter((activity) => activity.leadId === seedData.leadId
      && activity.kind === 'appointment' && activity.status === 'scheduled');
  if (expectations.appointment === true) {
    const booking = trail.find((call) => call.name === 'book_appointment');
    expect(appointments).toHaveLength(1);
    expect(appointments[0]).toMatchObject({
      accountId: seedData.accountId, leadId: seedData.leadId, status: 'scheduled',
    });
    expect(appointments[0]?.startsAt.toISOString()).toBe(booking?.input.starts_at);
    expect(offered.flat().some((slot) => slot.user_id === booking?.input.user_id
      && slot.starts_at === booking?.input.starts_at)).toBe(true);
  } else if (expectations.appointment === false) {
    expect(appointments).toEqual([]);
  }

  const calls = (await seedData.db.select().from(schema.modelCalls))
    .filter((call) => call.leadId === seedData.leadId);
  if (expectations.modelCalled === true) expect(calls.length).toBeGreaterThan(0);
  if (expectations.modelCalled === false) expect(calls).toEqual([]);
}

describe('golden conversations (mock)', () => {
  for (const golden of GOLDEN_CASES) {
    it(golden.name, async () => {
      await checkCase(golden, mockModel(golden), MODEL_ID);
    });
  }
});

const liveModelId = process.env.EVAL_LIVE === '1' ? process.env.ASSISTANT_MODEL : undefined;
// Eval-only key: the runtime has no hosted key, so live evals take one from the operator.
const liveApiKey = process.env.EVAL_BYOK_API_KEY;
const liveReady = Boolean(liveModelId && liveApiKey);
const liveModel = liveReady ? createOpenAI({ apiKey: liveApiKey! })(liveModelId!) : undefined;
const liveDescribe = liveReady ? describe : describe.skip;

liveDescribe('golden conversations (live)', () => {
  for (const golden of GOLDEN_CASES) {
    it(golden.name, async () => {
      if (!liveModel || !liveModelId) throw new Error('live eval is not configured');
      await checkCase(golden, liveModel, liveModelId);
    }, 120_000);
  }
});
