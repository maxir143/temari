import type { Actor } from '@temari/contracts';
import type { Db } from '../db/client.ts';
import { accounts, connections, leadContacts, leads } from '../db/schema.ts';
import { newId } from '../ids.ts';
import type { CommandContext } from '../pipeline.ts';
import { createTestDb } from '../testing.ts';

export const accountA = '018f0000-0000-7000-8000-00000000000a';
export const accountB = '018f0000-0000-7000-8000-00000000000b';
export const phone = '+525512345678';
export const email = 'ana@example.com';

export const apiKeyActor: Actor = { type: 'api_key', id: 'test_key' };
export const userActor: Actor = { type: 'api_key', id: 'test_user' };
export const operatorActor: Actor = { type: 'operator', id: 'test_operator' };
export const assistantActor: Actor = { type: 'assistant', id: 'test_assistant' };
export const integrationActor: Actor = { type: 'integration', id: 'test_webhook' };
export const systemActor: Actor = { type: 'system', id: 'test_system' };

export function context(accountId: string, actor: Actor = apiKeyActor): CommandContext {
  return {
    accountId,
    actor,
    correlationId: 'test_correlation',
    scopes: ['leads:write', 'leads:read'],
  };
}

export async function freshDb(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(accounts).values([accountA, accountB].map((id) => ({
    id,
    email: `${id}@example.test`,
    name: 'Test broker',
    country: 'MX',
    timezone: 'America/Mexico_City',
  })));
  return db;
}

export async function seedLead(
  db: Db,
  input: {
    accountId?: string;
    leadPhone?: string;
    leadEmail?: string | null;
    assistantState?: string;
    ref_source?: string;
    ref_id?: string;
    connectionSource?: 'csv' | 'api' | 'whatsapp' | 'sms' | 'email';
    connectionStatus?: 'active' | 'disabled';
  } = {},
): Promise<{ leadId: string; connectionId: string }> {
  const accountId = input.accountId ?? accountA;
  const leadId = newId();
  const connectionId = newId();
  await db.insert(leads).values({
    id: leadId,
    accountId,
    assistantState: input.assistantState ?? 'active',
    refSource: input.ref_source ?? null,
    refId: input.ref_id ?? null,
  });
  await db.insert(leadContacts).values([
    {
      id: newId(),
      accountId,
      leadId,
      kind: 'phone',
      value: input.leadPhone ?? phone,
      isPrimary: true,
    },
    ...(input.leadEmail === null ? [] : [{
      id: newId(),
      accountId,
      leadId,
      kind: 'email' as const,
      value: input.leadEmail ?? email,
      isPrimary: true,
    }]),
  ]);
  await db.insert(connections).values({
    id: connectionId,
    accountId,
    source: input.connectionSource ?? 'api',
    status: input.connectionStatus ?? 'active',
    name: 'Test channel',
  });
  return { leadId, connectionId };
}
