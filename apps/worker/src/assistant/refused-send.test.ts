import { newId, type Db } from '@temari/core';
import { schema } from '@temari/core/testing';;
import { createTestDb } from '@temari/core/testing';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { runAssistant, type AssistantRunJob } from './run.ts';

const ACCOUNT = '018f0000-0000-7000-8000-00000000000b';
const MODEL_ID = 'review-model';
const PHONE = '+525512345678';

async function seedWhatsappLead(): Promise<{ db: Db; leadId: string; connectionId: string }> {
  const db = await createTestDb();
  const leadId = newId();
  const connectionId = newId();
  await db.insert(schema.accounts).values({
    id: ACCOUNT, name: 'Review broker', country: 'MX', timezone: 'America/Mexico_City',
  });
  await db.insert(schema.leads).values({
    id: leadId, accountId: ACCOUNT, assistantState: 'active',
  });
  await db.insert(schema.leadContacts).values({
    id: newId(), accountId: ACCOUNT, leadId, kind: 'phone', value: PHONE, isPrimary: true,
  });
  await db.insert(schema.connections).values({
    id: connectionId, accountId: ACCOUNT, source: 'twilio', name: 'Review WhatsApp',
    status: 'active',
  });
  return { db, leadId, connectionId };
}

/** No inbound message exists, so WhatsApp policy refuses the send as template_required. */
function sendReplyModel() {
  return new MockLanguageModelV4({
    modelId: MODEL_ID,
    doGenerate: async () => ({
      content: [{
        type: 'tool-call' as const,
        toolCallId: 'call-send',
        toolName: 'send_reply',
        input: JSON.stringify({ text: 'Hola' }),
      }],
      finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}

describe('assistant handoff on a refused send', () => {
  it('records "send refused: send_blocked" and writes no message', async () => {
    const { db, leadId, connectionId } = await seedWhatsappLead();
    const job: AssistantRunJob = {
      accountId: ACCOUNT,
      leadId,
      purpose: 'reply',
      target: { channel: 'whatsapp', connectionId, to: PHONE },
      correlationId: 'review_refused_send',
    };

    const result = await runAssistant({
      db, model: sendReplyModel(), modelId: MODEL_ID,
    }, job);

    expect(result).toEqual({ status: 'handed_off' });
    const [lead] = await db.select().from(schema.leads);
    expect(lead?.assistantState).toBe('handoff');
    expect(await db.select().from(schema.messages)).toEqual([]);
    const handoff = (await db.select().from(schema.outbox))
      .find((event) => event.type === 'temari.lead.handed_off.v1');
    expect(handoff?.envelope.data).toMatchObject({ reason: 'send refused: send_blocked' });
  });
});
