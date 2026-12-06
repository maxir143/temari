import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { inboundQuarantine } from '../db/schema.ts';
import { newId } from '../ids.ts';
import { encryptSecret, type SecretKey } from '../secrets.ts';

export type QuarantineInboundInput = {
  source: string;
  /** Raw provider bytes; the hash is over these bytes, never over a re-serialization. */
  body: Buffer;
  reason: string;
  connectionHint?: string | null;
  secretsKey: SecretKey;
};

/** Keep an unparseable body for the operator; a provider retry increments the same row. */
export async function quarantineInbound(db: Db, input: QuarantineInboundInput): Promise<void> {
  const bodyHash = createHash('sha256').update(input.body).digest('hex');
  const bodyCiphertext = encryptSecret(input.body.toString('base64url'), input.secretsKey);
  await db.insert(inboundQuarantine).values({
    id: newId(),
    source: input.source,
    connectionHint: input.connectionHint ?? null,
    bodyHash,
    bodyCiphertext,
    reason: input.reason,
  }).onConflictDoUpdate({
    target: [inboundQuarantine.source, inboundQuarantine.bodyHash],
    set: {
      attempts: sql`${inboundQuarantine.attempts} + 1`,
      lastSeenAt: new Date(),
    },
  });
}
