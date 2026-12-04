import { webhookDelete } from '@temari/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import { webhookSubscriptions } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { Handler } from '../pipeline.ts';

export const webhookDeleteHandler: Handler = async (tx, input, ctx) => {
  const parsed = webhookDelete.input.parse(input);
  if (!ctx.accountId) throw new CommandError('forbidden');

  const rows = await tx
    .update(webhookSubscriptions)
    .set({ deletedAt: new Date(), status: 'disabled' })
    .where(and(
      eq(webhookSubscriptions.id, parsed.webhook_id),
      eq(webhookSubscriptions.accountId, ctx.accountId),
      isNull(webhookSubscriptions.deletedAt),
    ))
    .returning({ id: webhookSubscriptions.id });
  if (rows.length === 0) throw new CommandError('not_found', 'webhook subscription not found');

  return { output: { deleted: true as const }, events: [] };
};
