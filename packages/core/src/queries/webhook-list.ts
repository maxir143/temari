import { webhookList } from '@temari/contracts';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { webhookSubscriptions } from '../db/schema.ts';
import type { QueryHandler } from './pipeline.ts';

export const webhookListHandler: QueryHandler = async (tx, input, ctx) => {
  webhookList.input.parse(input);

  // Explicit columns: the secret is only shown at creation and never stored in plain text.
  const rows = await tx
    .select({
      id: webhookSubscriptions.id,
      url: webhookSubscriptions.url,
      eventTypes: webhookSubscriptions.eventTypes,
      status: webhookSubscriptions.status,
      createdAt: webhookSubscriptions.createdAt,
    })
    .from(webhookSubscriptions)
    .where(and(
      eq(webhookSubscriptions.accountId, ctx.accountId),
      isNull(webhookSubscriptions.deletedAt),
    ))
    .orderBy(desc(webhookSubscriptions.createdAt), desc(webhookSubscriptions.id));

  return {
    items: rows.map((row) => ({
      id: row.id,
      url: row.url,
      event_types: row.eventTypes,
      status: row.status,
      created_at: row.createdAt.toISOString(),
    })),
  };
};
