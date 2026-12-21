import { LeadStage } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { EmittedEvent, Tx } from '../pipeline.ts';

export type Stage = z.infer<typeof LeadStage>;

/** One table for send, book, trash and reopen: copied rules drift (docs/heuristics.md). */
const TRANSITIONS: Record<Stage, readonly Stage[]> = {
  new: ['contacted', 'appointment', 'trash', 'discarded'],
  contacted: ['appointment', 'trash', 'discarded'],
  appointment: ['trash', 'discarded'],
  trash: ['new'],
  discarded: ['new'],
};

/** Applies a stage move and emits the funnel event inside the caller's transaction. */
export async function moveLeadStage(tx: Tx, input: {
  accountId: string;
  leadId: string;
  from: Stage;
  to: Stage;
  reason?: string;
  now?: Date;
}): Promise<EmittedEvent[]> {
  if (input.from !== input.to && !TRANSITIONS[input.from].includes(input.to)) {
    throw new CommandError('invalid_input', `invalid stage transition: ${input.from} -> ${input.to}`);
  }
  // A same-stage call still touches updated_at: active conversations lead lead.list.
  const [updated] = await tx.update(leads)
    .set({ stage: input.to, updatedAt: input.now ?? new Date() })
    .where(and(eq(leads.id, input.leadId), eq(leads.accountId, input.accountId)))
    .returning({ refSource: leads.refSource, refId: leads.refId });
  if (input.from === input.to) return [];

  return [{
    type: 'temari.lead.stage_changed.v1',
    accountId: input.accountId,
    subject: `lead/${input.leadId}`,
    data: {
      lead_id: input.leadId,
      ref_source: updated?.refSource ?? null,
      ref_id: updated?.refId ?? null,
      from: input.from,
      to: input.to,
      ...(input.reason ? { reason: input.reason } : {}),
    },
  }];
}
