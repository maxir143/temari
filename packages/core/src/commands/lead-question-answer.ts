import { leadQuestionAnswer } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leadQuestions, leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

const ACTOR_TYPES = ['api_key', 'operator'] as const;

/** A person's answer to an open question. Sends nothing; the assistant reads it on its next run. */
export const leadQuestionAnswerHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadQuestionAnswer.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) {
    throw new CommandError('forbidden');
  }
  const accountId = ctx.accountId;

  const [question] = await tx
    .select({
      id: leadQuestions.id,
      leadId: leadQuestions.leadId,
      propertyId: leadQuestions.propertyId,
      answer: leadQuestions.answer,
    })
    .from(leadQuestions)
    .where(and(eq(leadQuestions.id, parsed.question_id), eq(leadQuestions.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!question) throw new CommandError('invalid_input', 'question not found');

  if (question.answer === parsed.answer) {
    return { output: { question_id: question.id, status: 'unchanged' }, events: [] };
  }

  const now = new Date();
  await tx.update(leadQuestions)
    .set({ answer: parsed.answer, answeredAt: now })
    .where(eq(leadQuestions.id, question.id));

  const [lead] = await tx
    .select({ refSource: leads.refSource, refId: leads.refId })
    .from(leads)
    .where(and(eq(leads.id, question.leadId), eq(leads.accountId, accountId)))
    .limit(1);

  return {
    output: { question_id: question.id, status: 'saved' },
    events: [{
      type: 'temari.lead.question_answered.v1',
      accountId,
      subject: `lead/${question.leadId}`,
      data: {
        lead_id: question.leadId,
        ref_source: lead?.refSource ?? null,
        ref_id: lead?.refId ?? null,
        question_id: question.id,
        property_id: question.propertyId,
      },
    }],
  };
};
