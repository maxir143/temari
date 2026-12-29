import { DEFAULT_ASSISTANT_KNOBS } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA, accountB, apiKeyActor, context, freshDb, seedLead,
} from '../conversations/test-support.ts';

import { assistantConfigs, conversations } from '../db/schema.ts';
import { executeCommand } from '../index.ts';
import type { CommandContext } from '../pipeline.ts';
import { executeQuery } from '../queries/pipeline.ts';

function settingsCtx(accountId: string, scopes: CommandContext['scopes'] = ['connections:write']): CommandContext {
  return {
    accountId,
    actor: apiKeyActor,
    correlationId: 'assistant_config_test',
    scopes,
  };
}

async function activeVersions(db: Awaited<ReturnType<typeof freshDb>>, accountId: string): Promise<number[]> {
  const rows = await db.select({ version: assistantConfigs.version })
    .from(assistantConfigs)
    .where(and(
      eq(assistantConfigs.accountId, accountId),
      eq(assistantConfigs.isActive, true),
    ));
  return rows.map((row) => row.version).sort((a, b) => a - b);
}

describe('assistant_config', () => {
  it('creates versions 1, 2, 3 with replace and leaves exactly one active', async () => {
    const db = await freshDb();
    const v1 = await executeCommand(db, 'assistant_config.create', {
      knobs: DEFAULT_ASSISTANT_KNOBS,
    }, settingsCtx(accountA)) as { config_id: string; version: number };
    expect(v1.version).toBe(1);

    const v2 = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, goal: 'qualify_only' },
    }, settingsCtx(accountA)) as { config_id: string; version: number };
    expect(v2.version).toBe(2);

    const v3 = await executeCommand(db, 'assistant_config.create', {
      activation: 'replace',
    }, settingsCtx(accountA)) as { config_id: string; version: number };
    expect(v3.version).toBe(3);

    const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
      items: Array<{ version: number; is_active: boolean; knobs: { goal: string } }>;
    };
    expect(list.items.map((item) => item.version)).toEqual([3, 2, 1]);
    expect(list.items.filter((item) => item.is_active).map((item) => item.version)).toEqual([3]);
    expect(list.items[0]!.knobs.goal).toBe('book_visit');
    expect(list.items[1]!.knobs.goal).toBe('qualify_only');
  });

  it('add keeps the current active versions and joins the new one; replace leaves one active', async () => {
    const db = await freshDb();
    await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA));
    await executeCommand(db, 'assistant_config.create', {
      activation: 'add',
    }, settingsCtx(accountA));
    expect(await activeVersions(db, accountA)).toEqual([1, 2]);

    // Ending the test with replace leaves exactly one active.
    await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA));
    expect(await activeVersions(db, accountA)).toEqual([3]);
  });

  it('keeps independent active sets per playbook across create and set_active', async () => {
    const db = await freshDb();
    const d1 = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as { config_id: string; version: number };
    const p1 = await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
    }, settingsCtx(accountA)) as { config_id: string; version: number };
    const p2 = await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
      activation: 'add',
    }, settingsCtx(accountA)) as { config_id: string; version: number };

    const activeByPlaybook = async () => {
      const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
        items: Array<{ config_id: string; version: number; playbook: string; is_active: boolean }>;
      };
      const result: Record<string, string[]> = {};
      for (const item of list.items) {
        const bucket = result[item.playbook] ?? [];
        if (item.is_active) bucket.push(item.config_id);
        result[item.playbook] = bucket;
      }
      return result;
    };

    expect(await activeByPlaybook()).toEqual({
      default: [d1.config_id],
      property_visit: [p2.config_id, p1.config_id],
    });

    // replace in default leaves property_visit's active set untouched.
    const d2 = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as { config_id: string };
    expect(await activeByPlaybook()).toEqual({
      default: [d2.config_id],
      property_visit: [p2.config_id, p1.config_id],
    });

    // set_active scopes its replace to property_visit and leaves default alone.
    await executeCommand(db, 'assistant_config.set_active', {
      config_ids: [p1.config_id],
    }, settingsCtx(accountA));
    expect(await activeByPlaybook()).toEqual({
      default: [d2.config_id],
      property_visit: [p1.config_id],
    });
  });

  it('set_active rejects ids from different playbooks', async () => {
    const db = await freshDb();
    const d1 = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as { config_id: string };
    const p1 = await executeCommand(db, 'assistant_config.create', {
      playbook: 'property_visit',
    }, settingsCtx(accountA)) as { config_id: string };

    await expect(executeCommand(db, 'assistant_config.set_active', {
      config_ids: [d1.config_id, p1.config_id],
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'invalid_input' });

    const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
      items: Array<{ config_id: string; playbook: string; is_active: boolean }>;
    };
    expect(list.items.filter((item) => item.is_active).map((item) => item.config_id).sort())
      .toEqual([d1.config_id, p1.config_id].sort());
  });

  it('set_active sets exactly that set, rejects empty and foreign ids', async () => {
    const db = await freshDb();
    const v1 = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as { config_id: string };
    const v2 = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as { config_id: string };

    const result = await executeCommand(db, 'assistant_config.set_active', {
      config_ids: [v2.config_id],
    }, settingsCtx(accountA)) as { config_ids: string[] };
    expect(result.config_ids).toEqual([v2.config_id]);
    expect(await activeVersions(db, accountA)).toEqual([2]);

    await expect(executeCommand(db, 'assistant_config.set_active', { config_ids: [] }, settingsCtx(accountA)))
      .rejects.toMatchObject({ code: 'invalid_input' });

    // UUID hex is case-insensitive: the same id in uppercase is one config, not a stranger.
    await executeCommand(db, 'assistant_config.set_active', {
      config_ids: [v1.config_id.toUpperCase()],
    }, settingsCtx(accountA));
    expect(await activeVersions(db, accountA)).toEqual([1]);
    await executeCommand(db, 'assistant_config.set_active', { config_ids: [v2.config_id] }, settingsCtx(accountA));

    // A config id from another account must be refused.
    await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountB));
    const [foreign] = await db.select({ id: assistantConfigs.id })
      .from(assistantConfigs)
      .where(eq(assistantConfigs.accountId, accountB));
    await expect(executeCommand(db, 'assistant_config.set_active', {
      config_ids: [v1.config_id, foreign!.id],
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await activeVersions(db, accountA)).toEqual([2]);
  });

  it('overwrite changes knobs in place, keeps the version and refuses a foreign config', async () => {
    const db = await freshDb();
    const created = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as {
      config_id: string;
      version: number;
    };

    const result = await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, tone: 'formal', offers: 'five' },
    }, settingsCtx(accountA)) as { version: number };
    expect(result.version).toBe(created.version);

    const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
      items: Array<{ knobs: { tone: string | null; offers: string }; version: number }>;
    };
    expect(list.items[0]!.knobs.tone).toBe('formal');
    expect(list.items[0]!.knobs.offers).toBe('five');
    expect(list.items[0]!.version).toBe(created.version);

    // Patch, not a reset: the omitted knobs keep their stored values.
    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { goal: 'qualify_only' },
    }, settingsCtx(accountA));
    const patched = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
      items: Array<{ knobs: { goal: string; tone: string | null; offers: string } }>;
    };
    expect(patched.items[0]!.knobs).toMatchObject({ goal: 'qualify_only', tone: 'formal', offers: 'five' });

    await expect(executeCommand(db, 'assistant_config.overwrite', {
      config_id: '018f0000-0000-7000-8000-00000000ffff',
      knobs: DEFAULT_ASSISTANT_KNOBS,
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'not_found' });

    // An empty patch changes nothing, so it must not be accepted: it would still
    // cut every pinned conversation over to now().
    await expect(executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: {},
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'invalid_input' });

    // Explicit clears are changes, not empty patches.
    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { tone: null, handoff_on: [] },
    }, settingsCtx(accountA));
    const cleared = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
      items: Array<{ knobs: { goal: string; tone: string | null; handoff_on: string[] } }>;
    };
    expect(cleared.items[0]!.knobs).toMatchObject({ goal: 'qualify_only', tone: null, handoff_on: [] });
  });

  it('round-trips agent name and presentation knobs', async () => {
    const db = await freshDb();
    await executeCommand(db, 'assistant_config.create', {
      knobs: {
        ...DEFAULT_ASSISTANT_KNOBS,
        agent_name: 'Sofía',
        presentation: '{{agent.name}}, asistente de {{account.name}}',
      },
    }, settingsCtx(accountA));

    const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
      items: Array<{ knobs: { agent_name: string | null; presentation: string | null } }>;
    };
    expect(list.items[0]!.knobs).toMatchObject({
      agent_name: 'Sofía',
      presentation: '{{agent.name}}, asistente de {{account.name}}',
    });
  });

  it('validates the handoff message on the merged knob set, not the patch alone', async () => {
    const db = await freshDb();
    const created = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, handoff_message_mode: 'always', handoff_message: 'Te escribirá una persona.' },
    }, settingsCtx(accountA)) as { config_id: string };

    // Clearing the text under an enabled mode is refused on the merged result.
    await expect(executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { handoff_message: null },
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'invalid_input' });

    // A patch with only the other half of the pair succeeds when the stored half completes it.
    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { handoff_message_mode: 'budget' },
    }, settingsCtx(accountA));
    const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
      items: Array<{ knobs: { handoff_message_mode: string; handoff_message: string | null } }>;
    };
    expect(list.items[0]!.knobs).toMatchObject({
      handoff_message_mode: 'budget',
      handoff_message: 'Te escribirá una persona.',
    });
  });

  it('round-trips the custom knobs and clears them back to the presets', async () => {
    const db = await freshDb();
    const custom = {
      follow_up_custom: { steps_hours: [12, 36], handoff_after_hours: 72 },
      pace_custom: { replies_24h: 7, context_messages: 10, max_steps: 4 },
      notice_minutes: 90,
      quiet_hours: { start: '20:00', end: '10:00' },
    };
    const created = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, ...custom },
    }, settingsCtx(accountA)) as { config_id: string };

    const readKnobs = async () => {
      const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
        items: Array<{ knobs: typeof custom }>;
      };
      return list.items[0]!.knobs;
    };
    expect(await readKnobs()).toMatchObject(custom);

    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { notice_minutes: 30 },
    }, settingsCtx(accountA));
    expect(await readKnobs()).toMatchObject({
      ...custom,
      notice_minutes: 30,
    });

    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: {
        follow_up_custom: null,
        pace_custom: null,
        notice_minutes: null,
        quiet_hours: null,
      },
    }, settingsCtx(accountA));
    expect(await readKnobs()).toMatchObject({
      follow_up_custom: null,
      pace_custom: null,
      notice_minutes: null,
      quiet_hours: null,
    });
  });

  it('round-trips the market knobs, clears them on overwrite and defaults them when omitted', async () => {
    const db = await freshDb();
    const market = {
      language: 'en',
      country: 'ES',
      calendar: 'fractional',
      meeting_modes: ['online'],
      inventory_tags: ['fractional'],
      host_servers: ['crm'],
    };
    await executeCommand(db, 'calendar.set', {
      name: 'fractional',
      timezone: 'Europe/Madrid',
      slots: [],
    }, settingsCtx(accountA, ['leads:write']));
    const created = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, ...market },
    }, settingsCtx(accountA)) as { config_id: string };

    const readKnobs = async () => {
      const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
        items: Array<{ knobs: Record<string, unknown> }>;
      };
      return list.items[0]!.knobs;
    };
    expect(await readKnobs()).toMatchObject(market);

    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: {
        language: null,
        country: null,
        calendar: null,
        meeting_modes: ['in_person'],
        inventory_tags: [],
        host_servers: null,
      },
    }, settingsCtx(accountA));
    expect(await readKnobs()).toMatchObject({
      language: null,
      country: null,
      calendar: null,
      meeting_modes: ['in_person'],
      inventory_tags: [],
      host_servers: null,
    });

    await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA));
    expect(await readKnobs()).toMatchObject({
      language: null,
      country: null,
      calendar: null,
      meeting_modes: ['in_person'],
      inventory_tags: [],
      host_servers: null,
    });
  });

  it('round-trips the agent timezone, keeps it on a patch without it, clears it on null and refuses an unknown zone', async () => {
    const db = await freshDb();
    const created = await executeCommand(db, 'assistant_config.create', {
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, timezone: 'Europe/Madrid' },
    }, settingsCtx(accountA)) as { config_id: string };
    const readTimezone = async () => {
      const list = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA)) as {
        items: Array<{ knobs: Record<string, unknown> }>;
      };
      return list.items[0]!.knobs.timezone;
    };
    expect(await readTimezone()).toBe('Europe/Madrid');

    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { language: 'en' },
    }, settingsCtx(accountA));
    expect(await readTimezone()).toBe('Europe/Madrid');

    await expect(executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { timezone: 'Mars/Olympus' },
    }, settingsCtx(accountA))).rejects.toThrow();

    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { timezone: null },
    }, settingsCtx(accountA));
    expect(await readTimezone()).toBeNull();
  });

  it('forbids a caller without the settings scope (agent role)', async () => {
    const db = await freshDb();
    await expect(executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA, ['leads:write', 'leads:read'])))
      .rejects.toMatchObject({ code: 'forbidden' });
    await expect(executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountA, ['leads:read'])))
      .rejects.toMatchObject({ code: 'forbidden' });
  });

  it('repin sets the pin and context_from; foreign ids are rejected', async () => {
    const db = await freshDb();
    const v1 = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as {
      config_id: string;
    };
    const v2 = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as {
      config_id: string;
    };
    await executeCommand(db, 'assistant_config.set_active', { config_ids: [v1.config_id] }, settingsCtx(accountA));

    const { leadId } = await seedLead(db, { leadPhone: '+5255711110000', leadEmail: 'repin0@example.com' });
    await executeCommand(db, 'message.receive', { lead_id: leadId, body: 'hola' }, context(accountA));
    const [session] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(session!.assistantConfigId).toBe(v1.config_id);
    expect(session!.contextFrom).toBeNull();

    // Any version (active or not) is allowed; the cutover writes context_from.
    const result = await executeCommand(db, 'conversation.assistant_repin', {
      conversation_id: session!.id,
      config_id: v2.config_id,
    }, settingsCtx(accountA)) as { conversation_id: string; config_id: string };
    expect(result).toEqual({ conversation_id: session!.id, config_id: v2.config_id });
    const [repinned] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(repinned!.assistantConfigId).toBe(v2.config_id);
    expect(repinned!.contextFrom).not.toBeNull();

    // A config id from another account must be refused.
    await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountB));
    const [foreign] = await db.select({ id: assistantConfigs.id })
      .from(assistantConfigs)
      .where(eq(assistantConfigs.accountId, accountB));
    await expect(executeCommand(db, 'conversation.assistant_repin', {
      conversation_id: session!.id,
      config_id: foreign!.id,
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'invalid_input' });
    // A conversation of another account must be refused.
    await expect(executeCommand(db, 'conversation.assistant_repin', {
      conversation_id: '018f0000-0000-7000-8000-00000000ffff',
      config_id: v1.config_id,
    }, settingsCtx(accountA))).rejects.toMatchObject({ code: 'not_found' });
    const [unchanged] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(unchanged!.assistantConfigId).toBe(v2.config_id);
  });

  it('overwrite cuts over every conversation pinned to the version, not others', async () => {
    const db = await freshDb();

    // One conversation with a null pin, created before the account had any config.
    const unpinned = await seedLead(db, { leadPhone: '+525572221003', leadEmail: 'ow3@example.com' });
    await executeCommand(db, 'message.receive', { lead_id: unpinned.leadId, body: 'hola' }, context(accountA));

    const created = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as {
      config_id: string;
    };

    // One conversation pinned at creation, one repinned to the same version (existing
    // cutover, overwritten to a later mark).
    const pinned = await seedLead(db, { leadPhone: '+525572221001', leadEmail: 'ow1@example.com' });
    await executeCommand(db, 'message.receive', { lead_id: pinned.leadId, body: 'hola' }, context(accountA));
    const repinned = await seedLead(db, { leadPhone: '+525572221002', leadEmail: 'ow2@example.com' });
    await executeCommand(db, 'message.receive', { lead_id: repinned.leadId, body: 'hola' }, context(accountA));
    const [repinnedSession] = await db.select()
      .from(conversations).where(eq(conversations.leadId, repinned.leadId));
    await executeCommand(db, 'conversation.assistant_repin', {
      conversation_id: repinnedSession!.id,
      config_id: created.config_id,
    }, settingsCtx(accountA));
    const [afterRepin] = await db.select()
      .from(conversations).where(eq(conversations.leadId, repinned.leadId));
    const earlier = afterRepin!.contextFrom!;

    await executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: { ...DEFAULT_ASSISTANT_KNOBS, goal: 'qualify_only' },
    }, settingsCtx(accountA));

    const [afterPinned] = await db.select()
      .from(conversations).where(eq(conversations.leadId, pinned.leadId));
    expect(afterPinned!.contextFrom).not.toBeNull();
    const [afterRepinned] = await db.select()
      .from(conversations).where(eq(conversations.leadId, repinned.leadId));
    expect(afterRepinned!.contextFrom!.getTime()).toBeGreaterThan(earlier.getTime());
    const [afterUnpinned] = await db.select()
      .from(conversations).where(eq(conversations.leadId, unpinned.leadId));
    expect(afterUnpinned!.contextFrom).toBeNull();
    expect(afterUnpinned!.assistantConfigId).toBeNull();
  });

  it('keeps accounts isolated: another account sees nothing and cannot touch rows', async () => {
    const db = await freshDb();
    const created = await executeCommand(db, 'assistant_config.create', {}, settingsCtx(accountA)) as { config_id: string };

    const listB = await executeQuery(db, 'assistant_config.list', {}, settingsCtx(accountB)) as {
      items: unknown[];
    };
    expect(listB.items).toEqual([]);

    await expect(executeCommand(db, 'assistant_config.overwrite', {
      config_id: created.config_id,
      knobs: DEFAULT_ASSISTANT_KNOBS,
    }, settingsCtx(accountB))).rejects.toMatchObject({ code: 'not_found' });
    await expect(executeCommand(db, 'assistant_config.set_active', {
      config_ids: [created.config_id],
    }, settingsCtx(accountB))).rejects.toMatchObject({ code: 'invalid_input' });
  });
});
