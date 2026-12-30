import { and, eq } from 'drizzle-orm';
import type { Conversation } from '../conversations/conversation.ts';
import { assistantConfigs, conversations, leads } from '../db/schema.ts';
import { takeOpenQuestions } from '../leads/open-questions.ts';
import type { Tx, EmittedEvent } from '../pipeline.ts';

/**
 * One handoff transition: assistant state to `handoff`, listening copied from the
 * pinned after_handoff knob, and the handoff note stored or cleared. Shared by
 * `lead.handoff` and human sends under `human_reply: stop_assistant`.
 */
export async function transitionLeadToHandoff(
  tx: Tx,
  input: {
    accountId: string;
    leadId: string;
    session: Pick<Conversation, 'id' | 'assistantConfigId' | 'tags'>;
    reason: string;
    note: string | null;
  },
): Promise<EmittedEvent> {
  const now = new Date();
  const [pinned] = input.session.assistantConfigId === null
    ? []
    : await tx
        .select({ afterHandoff: assistantConfigs.afterHandoff })
        .from(assistantConfigs)
        .where(and(
          eq(assistantConfigs.id, input.session.assistantConfigId),
          eq(assistantConfigs.accountId, input.accountId),
        ))
        .limit(1);
  const afterHandoff = pinned?.afterHandoff ?? 'listen';
  const [lead] = await tx
    .select({ refSource: leads.refSource, refId: leads.refId })
    .from(leads)
    .where(and(eq(leads.id, input.leadId), eq(leads.accountId, input.accountId)))
    .limit(1);

  const openQuestions = await takeOpenQuestions(tx, input.accountId, input.leadId);

  await tx.update(leads)
    .set({ assistantState: 'handoff', updatedAt: now })
    .where(eq(leads.id, input.leadId));
  await tx.update(conversations)
    .set({
      listening: afterHandoff === 'listen',
      handoffNote: input.note,
      handoffNoteAt: input.note === null ? null : now,
      updatedAt: now,
    })
    .where(eq(conversations.id, input.session.id));

  return {
    type: 'temari.lead.handed_off.v1',
    accountId: input.accountId,
    subject: `lead/${input.leadId}`,
    data: {
      lead_id: input.leadId,
      ref_source: lead?.refSource ?? null,
      ref_id: lead?.refId ?? null,
      reason: input.reason,
      note: input.note,
      repeat: false,
      tags: input.session.tags,
      open_questions: openQuestions,
    },
  };
}
