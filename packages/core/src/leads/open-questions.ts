import { and, eq, isNull } from 'drizzle-orm';
import { leadQuestions } from '../db/schema.ts';
import type { Tx } from '../pipeline.ts';

/**
 * Delivers the lead's open questions with a handoff: marks every unanswered question not
 * yet delivered, oldest first. Runs in the handoff's transaction, so a refused or rolled-back
 * handoff delivers nothing.
 */
export async function takeOpenQuestions(tx: Tx, accountId: string, leadId: string) {
  const rows = await tx.update(leadQuestions)
    .set({ handedOffAt: new Date() })
    .where(and(
      eq(leadQuestions.accountId, accountId),
      eq(leadQuestions.leadId, leadId),
      isNull(leadQuestions.answer),
      isNull(leadQuestions.handedOffAt),
    ))
    .returning({
      id: leadQuestions.id,
      messageId: leadQuestions.messageId,
      propertyId: leadQuestions.propertyId,
      missing: leadQuestions.missing,
      createdAt: leadQuestions.createdAt,
    });
  return rows
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
    .map((row) => ({
      question_id: row.id,
      message_id: row.messageId,
      property_id: row.propertyId,
      missing: row.missing,
      asked_at: row.createdAt.toISOString(),
    }));
}
