import { secretGet, secretList } from '@temari/contracts';
import { and, eq } from 'drizzle-orm';
import { accountSecrets, modelSlots } from '../db/schema.ts';
import { CommandError } from '../errors.ts';
import type { QueryHandler } from './pipeline.ts';

/** Explicit columns only: ciphertext and created_by never leave the account scope. */
const columns = {
  id: accountSecrets.id,
  provider: accountSecrets.provider,
  label: accountSecrets.label,
  last4: accountSecrets.last4,
  version: accountSecrets.version,
  metadata: accountSecrets.metadata,
  createdAt: accountSecrets.createdAt,
  rotatedAt: accountSecrets.rotatedAt,
};

type SecretRow = {
  id: string;
  provider: string;
  label: string;
  last4: string;
  version: number;
  metadata: Record<string, string | number | boolean>;
  createdAt: Date;
  rotatedAt: Date;
};

function present(row: SecretRow, used: Set<string>) {
  return {
    secret_id: row.id,
    provider: row.provider,
    label: row.label,
    last4: row.last4,
    version: row.version,
    metadata: row.metadata,
    created_at: row.createdAt.toISOString(),
    rotated_at: row.rotatedAt.toISOString(),
    in_use: used.has(row.id),
  };
}

export const secretGetHandler: QueryHandler = async (tx, input, ctx) => {
  secretGet.input.parse(input);
  const [row] = await tx.select(columns).from(accountSecrets).where(and(
    eq(accountSecrets.id, input.secret_id),
    eq(accountSecrets.accountId, ctx.accountId),
  )).limit(1);
  if (!row) throw new CommandError('not_found', 'secret_not_found');

  const bound = await tx.select({ secretId: modelSlots.secretId }).from(modelSlots)
    .where(eq(modelSlots.accountId, ctx.accountId));
  return present(row, new Set(bound.map((slot) => slot.secretId)));
};

export const secretListHandler: QueryHandler = async (tx, input, ctx) => {
  secretList.input.parse(input);
  const [rows, bound] = await Promise.all([
    tx.select(columns).from(accountSecrets)
      .where(eq(accountSecrets.accountId, ctx.accountId)),
    tx.select({ secretId: modelSlots.secretId }).from(modelSlots)
      .where(eq(modelSlots.accountId, ctx.accountId)),
  ]);
  const used = new Set(bound.map((slot) => slot.secretId));
  return { items: rows.map((row) => present(row, used)) };
};
