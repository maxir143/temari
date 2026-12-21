import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { loadConversationConfig } from '../assistant/conversation-config.ts';
import { executeCommand } from '../index.ts';
import { assistantConfigs, conversations } from '../db/schema.ts';
import type { CommandContext } from '../pipeline.ts';
import { accountA, apiKeyActor, context, freshDb, seedLead } from './test-support.ts';

function settingsCtx(accountId: string): CommandContext {
  return { accountId, actor: apiKeyActor, correlationId: 'pin_test', scopes: ['connections:write'] };
}

const receiveCtx = context;
let counter = 0;

// lead_contacts is unique on (account, kind, value): every lead gets its own phone.
async function newLead(db: Awaited<ReturnType<typeof freshDb>>, n: number) {
  return seedLead(db, { leadPhone: `+525500000000${n}`, leadEmail: `lead${n}@example.com` });
}

async function pinnedVersion(db: Awaited<ReturnType<typeof freshDb>>, leadId: string): Promise<number | null> {
  const [row] = await db
    .select({ version: assistantConfigs.version })
    .from(conversations)
    .leftJoin(assistantConfigs, eq(conversations.assistantConfigId, assistantConfigs.id))
    .where(eq(conversations.leadId, leadId));
  return row?.version ?? null;
}

describe('pin on session create', () => {
  it('pins null when the account has no config', async () => {
    const db = await freshDb();
    const { leadId } = await newLead(db, counter++);
    await executeCommand(db, 'message.receive', { lead_id: leadId, body: 'hola' }, receiveCtx(accountA));
    expect(await pinnedVersion(db, leadId)).toBeNull();
  });

  it('pins the only active version; the session keeps it when the active set changes', async () => {
    const db = await freshDb();
    const v1 = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, tone: 'warm' },
    }, settingsCtx(accountA)) as { config_id: string; version: number };
    const { leadId } = await newLead(db, counter++);
    await executeCommand(db, 'message.receive', { lead_id: leadId, body: 'hola' }, receiveCtx(accountA));
    expect(await pinnedVersion(db, leadId)).toBe(1);

    // Ending the test with replace: the existing session keeps its pin.
    await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, tone: 'formal' },
    }, settingsCtx(accountA));
    await executeCommand(db, 'message.receive', { lead_id: leadId, body: 'otra' }, receiveCtx(accountA));
    expect(await pinnedVersion(db, leadId)).toBe(1);

    const [row] = await db.select()
      .from(conversations)
      .where(eq(conversations.leadId, leadId));
    expect(row!.assistantConfigId).toBe(v1.config_id);
  });

  it('pins only a default playbook version even when another playbook has actives', async () => {
    const db = await freshDb();
    await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
    }, settingsCtx(accountA));

    // No default active version → null pin, even though property_visit has one.
    const first = await newLead(db, counter++);
    await executeCommand(db, 'message.receive', { lead_id: first.leadId, body: 'hola' }, receiveCtx(accountA));
    expect(await pinnedVersion(db, first.leadId)).toBeNull();

    const created = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as {
      config_id: string;
      version: number;
    };
    const second = await newLead(db, counter++);
    await executeCommand(db, 'message.receive', { lead_id: second.leadId, body: 'hola' }, receiveCtx(accountA));
    expect(await pinnedVersion(db, second.leadId)).toBe(created.version);
    const [session] = await db.select().from(conversations).where(eq(conversations.leadId, second.leadId));
    expect(session!.assistantConfigId).toBe(created.config_id);
  });

  it('alternates two active versions A, B, A, B over four new leads', async () => {
    const db = await freshDb();
    await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA));
    await executeCommand(db, 'assistant_config.create', { activation: 'add' }, settingsCtx(accountA));

    const leads = [];
    for (let i = 0; i < 4; i += 1) {
      const seeded = await newLead(db, counter++);
      await executeCommand(db, 'message.receive', { lead_id: seeded.leadId, body: 'hola' }, receiveCtx(accountA));
      leads.push(seeded.leadId);
    }
    const versions = [];
    for (const leadId of leads) versions.push(await pinnedVersion(db, leadId));
    expect(versions).toEqual([1, 2, 1, 2]);
  });
});

describe('loadConversationConfig', () => {
  it('returns built-in defaults for a null pin and the pinned knobs otherwise', async () => {
    const db = await freshDb();
    const { leadId } = await newLead(db, counter++);
    await executeCommand(db, 'message.receive', { lead_id: leadId, body: 'hola' }, receiveCtx(accountA));

    const unpinned = await loadConversationConfig(db, accountA, leadId);
    expect(unpinned.configId).toBeNull();
    expect(unpinned.version).toBeNull();
    expect(unpinned.knobs).toEqual(DEFAULT_ASSISTANT_KNOBS);
    expect(unpinned.contextFrom).toBeNull();

    const created = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, goal: 'qualify_only', pace: 'compact' },
    }, settingsCtx(accountA)) as { config_id: string; version: number };
    await executeCommand(db, 'conversation.assistant_repin', {
      conversation_id: (await db.select({ id: conversations.id }).from(conversations)
        .where(eq(conversations.leadId, leadId)))[0]!.id,
      config_id: created.config_id,
    }, settingsCtx(accountA));

    const pinned = await loadConversationConfig(db, accountA, leadId);
    expect(pinned.configId).toBe(created.config_id);
    expect(pinned.version).toBe(created.version);
    expect(pinned.knobs.goal).toBe('qualify_only');
    expect(pinned.knobs.pace).toBe('compact');
    expect(pinned.contextFrom).not.toBeNull();
  });

  it('refuses a config id that does not belong to the conversation account', async () => {
    const db = await freshDb();
    const { leadId } = await newLead(db, counter++);
    await executeCommand(db, 'message.receive', { lead_id: leadId, body: 'hola' }, receiveCtx(accountA));
    const conversationId = (await db.select({ id: conversations.id }).from(conversations)
      .where(eq(conversations.leadId, leadId)))[0]!.id;

    await expect(executeCommand(db, 'conversation.assistant_repin', {
      conversation_id: conversationId,
      config_id: '018f0000-0000-7000-8000-00000000ffff',
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
    const [row] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(row!.assistantConfigId).toBeNull();
    expect(row!.contextFrom).toBeNull();
  });
});
