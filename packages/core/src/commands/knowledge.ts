import { knowledgeDelete, knowledgeUpsert } from '@temari/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { accounts, knowledgeNotes } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { Handler } from '../pipeline.ts';

const MAX_NOTES = 500;

export const knowledgeUpsertHandler: Handler = async (tx, input, ctx) => {
  const parsed = knowledgeUpsert.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const accountId = ctx.accountId;

  if (!parsed.note_id) {
    // shortcut: 500 notes per account, raise when an account hits it.
    await tx.select({ id: accounts.id }).from(accounts)
      .where(eq(accounts.id, accountId)).for('update');
    const [count] = await tx.select({ value: sql<number>`count(*)::int` })
      .from(knowledgeNotes)
      .where(eq(knowledgeNotes.accountId, accountId));
    if ((count?.value ?? 0) >= MAX_NOTES) {
      throw new CommandError('invalid_input', 'knowledge_note_limit');
    }
    const noteId = newId();
    await tx.insert(knowledgeNotes).values({
      id: noteId,
      accountId,
      title: parsed.title,
      body: parsed.body,
      topic: parsed.topic ?? 'general',
    });
    return { output: { note_id: noteId, created: true }, events: [] };
  }

  const [existing] = await tx.select({ id: knowledgeNotes.id, topic: knowledgeNotes.topic })
    .from(knowledgeNotes)
    .where(and(eq(knowledgeNotes.id, parsed.note_id), eq(knowledgeNotes.accountId, accountId)))
    .limit(1);
  if (!existing) throw new CommandError('not_found', 'knowledge_note_not_found');
  await tx.update(knowledgeNotes)
    .set({
      title: parsed.title,
      body: parsed.body,
      topic: parsed.topic ?? existing.topic,
      updatedAt: new Date(),
    })
    .where(and(eq(knowledgeNotes.id, parsed.note_id), eq(knowledgeNotes.accountId, accountId)));
  return { output: { note_id: parsed.note_id, created: false }, events: [] };
};

export const knowledgeDeleteHandler: Handler = async (tx, input, ctx) => {
  const parsed = knowledgeDelete.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');
  const deleted = await tx.delete(knowledgeNotes)
    .where(and(eq(knowledgeNotes.id, parsed.note_id), eq(knowledgeNotes.accountId, ctx.accountId)))
    .returning({ id: knowledgeNotes.id });
  if (deleted.length === 0) throw new CommandError('not_found', 'knowledge_note_not_found');
  return { output: { deleted: true }, events: [] };
};
