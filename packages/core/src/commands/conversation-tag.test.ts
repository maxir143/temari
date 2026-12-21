import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accountA,
  accountB,
  apiKeyActor,
  assistantActor,
  context,
  freshDb,
  seedLead,
} from '../conversations/test-support.ts';
import { conversations, outbox } from '../db/schema.ts';
import { executeCommand, executeQuery } from '../index.ts';

type TagsOutput = { tags: string[] };

describe('conversation tags', () => {
  it('keeps one tag when the assistant tags complaint twice', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const ctx = context(accountA, assistantActor);

    const first = await executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'complaint',
    }, ctx) as TagsOutput;
    const second = await executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'complaint',
    }, ctx) as TagsOutput;

    expect(first).toEqual({ tags: ['complaint'] });
    expect(second).toEqual({ tags: ['complaint'] });
    const [row] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(row?.tags).toEqual(['complaint']);
  });

  it('creates the session on the internal channel without setting a routing route', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);

    await executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'complaint',
    }, context(accountA, assistantActor));

    const [row] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(row?.channel).toBe('internal');
    expect(row?.meta).toEqual({});
  });

  it('does not let another account tag or untag a lead conversation', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'complaint',
    }, context(accountA, apiKeyActor));

    await expect(executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'legal',
    }, context(accountB, apiKeyActor))).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(executeCommand(db, 'conversation.untag', {
      lead_id: leadId, tag: 'complaint',
    }, context(accountB, apiKeyActor))).rejects.toMatchObject({ code: 'invalid_input' });

    const [row] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(row?.tags).toEqual(['complaint']);
  });

  it('forbids the assistant from untagging a conversation', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'complaint',
    }, context(accountA, apiKeyActor));

    await expect(executeCommand(db, 'conversation.untag', {
      lead_id: leadId, tag: 'complaint',
    }, context(accountA, assistantActor))).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('lets a human untag clear the tag', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    const ctx = context(accountA, apiKeyActor);
    await executeCommand(db, 'conversation.tag', { lead_id: leadId, tag: 'legal' }, ctx);

    const result = await executeCommand(db, 'conversation.untag', {
      lead_id: leadId, tag: 'legal',
    }, ctx) as TagsOutput;

    expect(result).toEqual({ tags: [] });
    const [row] = await db.select().from(conversations).where(eq(conversations.leadId, leadId));
    expect(row?.tags).toEqual([]);
  });

  it('returns the conversation tags on lead.get', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'legal',
    }, context(accountA, assistantActor));

    const result = await executeQuery(db, 'lead.get', { lead_id: leadId }, context(accountA, apiKeyActor)) as {
      tags: string[];
    };

    expect(result.tags).toEqual(['legal']);
  });

  it('carries the current tags on the lead.handoff event', async () => {
    const db = await freshDb();
    const { leadId } = await seedLead(db);
    await executeCommand(db, 'conversation.tag', {
      lead_id: leadId, tag: 'complaint',
    }, context(accountA, assistantActor));

    await executeCommand(db, 'lead.handoff', {
      lead_id: leadId, reason: 'queja del servicio',
    }, context(accountA, assistantActor));

    const [row] = await db.select().from(outbox)
      .where(eq(outbox.type, 'temari.lead.handed_off.v1'));
    expect(row?.envelope.data).toMatchObject({
      lead_id: leadId,
      reason: 'queja del servicio',
      tags: ['complaint'],
    });
  });
});
