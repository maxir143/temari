import { leadQuestionSave } from '@temari/contracts';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { conversations, leadQuestions, leads, messages } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { sameQuestion } from '../leads/question-match.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';
import {
  accountPropertyIdById,
  assertAssistantStateAllows,
  assertLeadStageOpen,
} from './appointment-shared.ts';

const ACTOR_TYPES = ['assistant', 'api_key', 'operator'] as const;

/** Open question the assistant promised a person would confirm. Repeats write and emit nothing. */
export const leadQuestionSaveHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadQuestionSave.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  if (!(ACTOR_TYPES as readonly string[]).includes(ctx.actor.type)) {
    throw new CommandError('forbidden');
  }
  const accountId = ctx.accountId;
  const now = new Date();

  const [lead] = await tx
    .select({
      id: leads.id,
      stage: leads.stage,
      assistantState: leads.assistantState,
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  if (ctx.actor.type === 'assistant') {
    assertLeadStageOpen(lead);
    assertAssistantStateAllows(lead, true);
  }

  const [message] = await tx
    .select({ id: messages.id, conversationId: messages.conversationId })
    .from(messages)
    .innerJoin(conversations, and(
      eq(conversations.id, messages.conversationId),
      eq(conversations.accountId, accountId),
    ))
    .where(and(
      eq(messages.id, parsed.message_id),
      eq(messages.accountId, accountId),
      eq(messages.direction, 'inbound'),
      eq(conversations.leadId, lead.id),
    ))
    .limit(1);
  if (!message) throw new CommandError('invalid_input', 'message not found');

  const propertyId = parsed.property_id
    ? await accountPropertyIdById(tx, accountId, parsed.property_id, ctx.inventoryScope)
    : null;

  const earlier = await tx
    .select({
      id: leadQuestions.id,
      missing: leadQuestions.missing,
      answer: leadQuestions.answer,
      handedOffAt: leadQuestions.handedOffAt,
    })
    .from(leadQuestions)
    .where(and(
      eq(leadQuestions.accountId, accountId),
      eq(leadQuestions.leadId, lead.id),
      propertyId === null
        ? isNull(leadQuestions.propertyId)
        : eq(leadQuestions.propertyId, propertyId),
    ))
    .orderBy(desc(leadQuestions.createdAt));
  // A delivered question nobody answered is open again only as a new question: the lead asked again.
  const repeated = earlier.find((row) => sameQuestion(row.missing, parsed.missing)
    && !(row.handedOffAt !== null && row.answer === null));
  if (repeated) {
    return {
      output: { question_id: repeated.id, status: 'repeated' },
      events: [],
    };
  }

  const questionId = newId();
  await tx.insert(leadQuestions).values({
    id: questionId,
    accountId,
    leadId: lead.id,
    conversationId: message.conversationId,
    messageId: message.id,
    propertyId,
    missing: parsed.missing,
    createdAt: now,
  });

  return {
    output: { question_id: questionId, status: 'saved' },
    events: [{
      type: 'temari.lead.question_saved.v1',
      accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        ref_source: lead.refSource,
        ref_id: lead.refId,
        question_id: questionId,
        conversation_id: message.conversationId,
        message_id: message.id,
        property_id: propertyId,
        missing: parsed.missing,
      },
    }],
  };
};
