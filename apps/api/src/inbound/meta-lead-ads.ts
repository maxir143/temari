import { createHash, timingSafeEqual } from 'node:crypto';
import { parseMetaWebhook, verifyMetaSignature } from '@temari/adapters';
import {
  executeCommand,
  findConnectionByRef,
  newId,
  quarantineInbound,
  type Db,
  type SecretKey,
} from '@temari/core';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';

const META_MAX_BODY = 256 * 1024;

export type MetaInboundConfig = {
  appSecret?: string;
  verifyToken?: string;
  secretsKey?: SecretKey;
};

function tokensMatch(left: string, right: string): boolean {
  const a = createHash('sha256').update(left, 'utf8').digest();
  const b = createHash('sha256').update(right, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/** Plain routes: Meta webhooks are stored raw, never exposed in the command OpenAPI. */
export function registerMetaLeadAdsInbound(
  app: OpenAPIHono,
  db: Db,
  config: MetaInboundConfig = {},
): void {
  const { appSecret, verifyToken, secretsKey } = config;
  const configured = Boolean(appSecret && verifyToken);

  app.get('/v1/inbound/meta_lead_ads', (c) => {
    if (!configured) return c.json({ error: 'meta_not_configured' }, 503);
    const challenge = c.req.query('hub.challenge');
    const mode = c.req.query('hub.mode');
    const token = c.req.query('hub.verify_token');
    if (mode !== 'subscribe' || !challenge || !token || !tokensMatch(token, verifyToken!)) {
      return c.json({ error: 'forbidden' }, 403);
    }
    return c.text(challenge, 200);
  });

  app.post(
    '/v1/inbound/meta_lead_ads',
    bodyLimit({
      maxSize: META_MAX_BODY,
      onError: (c) => c.json({ error: 'payload_too_large' }, 413),
    }),
    async (c) => {
      if (!configured) return c.json({ error: 'meta_not_configured' }, 503);

      const raw = Buffer.from(await c.req.arrayBuffer());
      if (!verifyMetaSignature(raw, c.req.header('x-hub-signature-256'), appSecret!)) {
        return c.json({ error: 'forbidden' }, 403);
      }

      let changes: ReturnType<typeof parseMetaWebhook>;
      try {
        changes = parseMetaWebhook(JSON.parse(raw.toString('utf8')));
      } catch {
        if (secretsKey) {
          await quarantineInbound(db, {
            source: 'meta_lead_ads',
            body: raw,
            reason: 'parse_failed',
            secretsKey,
          });
        } else {
          console.log(JSON.stringify({ event: 'quarantine_unconfigured', source: 'meta_lead_ads' }));
        }
        return c.json({ error: 'parse_failed' }, 500);
      }

      let unrouted = 0;
      for (const change of changes) {
        const connection = await findConnectionByRef(db, 'meta_lead_ads', change.pageId);
        if (!connection) {
          unrouted += 1;
          continue;
        }
        await executeCommand(
          db,
          'inbound.accept',
          {
            connection_id: connection.connectionId,
            payload: change.value,
            dedup_key: change.leadgenId,
          },
          {
            accountId: connection.accountId,
            actor: { type: 'integration', id: connection.connectionId },
            correlationId: c.req.header('x-request-id') ?? newId(),
          },
        );
      }
      if (unrouted > 0) console.log(JSON.stringify({ event: 'meta_unrouted', count: unrouted }));
      return c.json({}, 200);
    },
  );
}
