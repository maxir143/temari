import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const metaLeadgenValue = z.object({
  leadgen_id: z.string().min(1).max(200),
  page_id: z.string().min(1).optional(),
  form_id: z.string().optional(),
  adgroup_id: z.string().optional(),
  ad_id: z.string().optional(),
  created_time: z.union([z.number(), z.string()]).optional(),
}).passthrough();

const metaWebhook = z.object({
  object: z.string().optional(),
  entry: z.array(z.object({
    id: z.string().min(1),
    time: z.number().optional(),
    changes: z.array(z.object({
      field: z.string(),
      value: z.unknown(),
    }).passthrough()),
  })),
}).passthrough();

export type MetaLeadgenValue = z.infer<typeof metaLeadgenValue>;
export type MetaLeadgenChange = {
  pageId: string;
  leadgenId: string;
  value: MetaLeadgenValue;
};

/** HMAC over the raw body bytes, compared in constant time. */
export function verifyMetaSignature(
  rawBody: string | Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!header || !appSecret) return false;
  const signature = /^sha256=([0-9a-f]{64})$/i.exec(header)?.[1];
  if (!signature) return false;
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = createHmac('sha256', appSecret).update(body).digest();
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}

/** Only leadgen changes become inbound records; the value is stored verbatim. */
export function parseMetaWebhook(json: unknown): MetaLeadgenChange[] {
  const webhook = metaWebhook.parse(json);
  return webhook.entry.flatMap((entry) =>
    entry.changes
      .filter((change) => change.field === 'leadgen')
      .map((change) => {
        const value = metaLeadgenValue.parse(change.value);
        return {
          pageId: value.page_id ?? entry.id,
          leadgenId: value.leadgen_id,
          value,
        };
      }),
  );
}
