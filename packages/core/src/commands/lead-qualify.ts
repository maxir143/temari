import { leadQualify, QualificationFields } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { leads } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export const leadQualifyHandler: Handler = async (tx, input, ctx) => {
  const parsed = leadQualify.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const [lead] = await tx
    .select({
      id: leads.id,
      qualification: leads.qualification,
      refSource: leads.refSource,
      refId: leads.refId,
    })
    .from(leads)
    .where(and(eq(leads.id, parsed.lead_id), eq(leads.accountId, ctx.accountId)))
    .limit(1)
    .for('update');
  if (!lead) throw new CommandError('invalid_input', 'lead not found');

  const qualification: Record<string, unknown> = { ...asRecord(lead.qualification) };
  const fields = QualificationFields.filter((field) => parsed[field] !== undefined);
  for (const field of fields) {
    qualification[field] = parsed[field];
  }

  const min = qualification.budget_min;
  const max = qualification.budget_max;
  if (typeof min === 'number' && typeof max === 'number' && min > max) {
    throw new CommandError('invalid_input', 'budget_min must not exceed budget_max');
  }

  await tx.update(leads)
    .set({
      qualification,
      updatedAt: new Date(),
    })
    .where(eq(leads.id, lead.id));

  return {
    output: { lead_id: lead.id },
    events: [{
      type: 'temari.lead.qualified.v1',
      accountId: ctx.accountId,
      subject: `lead/${lead.id}`,
      data: {
        lead_id: lead.id,
        ref_source: lead.refSource,
        ref_id: lead.refId,
        fields,
      },
    }],
  };
};
