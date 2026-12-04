import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { conversations, messages } from '../db/schema.ts';
import { withAccount, withSystem } from '../db/scope.ts';
import { newId } from '../ids.ts';
import { accountA, accountB, apiKeyActor, freshDb, phone, seedLead } from './test-support.ts';

describe('conversation row level security', () => {
  it('hides account A conversations and messages from account B', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db);
    const conversationId = newId();
    await db.insert(conversations).values({
      id: conversationId,
      accountId: accountA,
      leadId,
      channel: 'whatsapp',
      connectionId,
      leadAddress: phone,
    });
    await db.insert(messages).values({
      id: newId(),
      accountId: accountA,
      conversationId,
      direction: 'outbound',
      body: 'Hola',
      status: 'queued',
      sentBy: apiKeyActor,
    });

    await withAccount(db, accountB, async (tx) => {
      expect(await tx.select().from(conversations)).toEqual([]);
      expect(await tx.select().from(messages)).toEqual([]);
    });
    await withSystem(db, async (tx) => {
      expect(await tx.select().from(conversations)).toEqual([]);
      expect(await tx.select().from(messages)).toEqual([]);
    });
  });

  it('blocks cross-tenant writes with WITH CHECK and lets the owner read its rows', async () => {
    const db = await freshDb();
    const { leadId, connectionId } = await seedLead(db);
    const [conversation] = await withAccount(db, accountA, (tx) => tx.insert(conversations).values({
      id: newId(),
      accountId: accountA,
      leadId,
      channel: 'whatsapp',
      connectionId,
      leadAddress: phone,
    }).returning());

    await withAccount(db, accountA, async (tx) => {
      expect(await tx.select().from(conversations).where(eq(conversations.id, conversation!.id)))
        .toHaveLength(1);
    });
    await expect(withAccount(db, accountB, (tx) => tx.insert(conversations).values({
      id: newId(),
      accountId: accountA,
      leadId,
      channel: 'whatsapp',
      connectionId,
      leadAddress: phone,
    }))).rejects.toThrow();
    await expect(withAccount(db, accountB, (tx) => tx.insert(messages).values({
      id: newId(),
      accountId: accountA,
      conversationId: conversation!.id,
      direction: 'inbound',
      body: 'Hola',
      status: 'received',
      sentBy: apiKeyActor,
    }))).rejects.toThrow();
    expect(await withAccount(db, accountB, (tx) => tx.select().from(messages))).toEqual([]);
  });

  it('enables and forces RLS with a tenant policy on both tables', async () => {
    const migration = await readFile(
      new URL('../../drizzle/0009_conversations_rls.sql', import.meta.url),
      'utf8',
    );
    for (const table of ['conversations', 'messages']) {
      expect(migration).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
      expect(migration).toContain(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      expect(migration).toContain(
        `CREATE POLICY "tenant_isolation" ON "${table}" FOR ALL TO "temari_app"`,
      );
    }
    expect(migration).toContain("USING (account_id = nullif(current_setting('app.account_id', true), '')::uuid)");
    expect(migration).toContain("WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid)");
  });
});
