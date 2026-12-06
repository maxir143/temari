import { parseGoogleAdsWebhook } from '@temari/adapters';
import {
  executeCommand,
  loadConnectionForSource,
  newId,
  quarantineInbound,
  verifyConnectionSecret,
  type Db,
  type SecretKey,
} from '@temari/core';
import { bodyLimit } from 'hono/body-limit';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { z } from 'zod';

const GOOGLE_ADS_MAX_BODY = 256 * 1024;

export type GoogleAdsInboundConfig = {
  secretsKey?: SecretKey;
};

/** Plain route: webhook payloads are stored raw, never exposed in the command OpenAPI. */
export function registerGoogleAdsInbound(
  app: OpenAPIHono,
  db: Db,
  config: GoogleAdsInboundConfig = {},
): void {
  const { secretsKey } = config;
  app.post(
    '/v1/inbound/google_ads/:connection_id',
    bodyLimit({
      maxSize: GOOGLE_ADS_MAX_BODY,
      onError: (c) => c.json({ error: 'payload_too_large' }, 413),
    }),
    async (c) => {
      const contentType = c.req.header('content-type') ?? '';
      if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
        return c.json({ error: 'unsupported_media_type' }, 415);
      }

      const connectionId = c.req.param('connection_id');
      const raw = Buffer.from(await c.req.arrayBuffer());
      let parsed: ReturnType<typeof parseGoogleAdsWebhook>;
      try {
        parsed = parseGoogleAdsWebhook(JSON.parse(raw.toString('utf8')));
      } catch {
        if (await loadConnectionForSource(db, connectionId, 'google_ads')) {
          if (secretsKey) {
            await quarantineInbound(db, {
              source: 'google_ads',
              body: raw,
              reason: 'parse_failed',
              connectionHint: connectionId,
              secretsKey,
            });
          } else {
            console.log(JSON.stringify({ event: 'quarantine_unconfigured', source: 'google_ads' }));
          }
          return c.json({ error: 'parse_failed' }, 500);
        }
        return c.json({ error: 'invalid_input' }, 400);
      }

      const verified = parsed.googleKey && z.uuid().safeParse(connectionId).success
        ? await verifyConnectionSecret(db, connectionId, parsed.googleKey)
        : null;
      if (!verified || verified.source !== 'google_ads') {
        return c.json({ error: 'forbidden' }, 403);
      }

      await executeCommand(
        db,
        'inbound.accept',
        {
          connection_id: connectionId,
          payload: parsed.payload,
          dedup_key: parsed.leadId,
        },
        {
          accountId: verified.accountId,
          actor: { type: 'integration', id: connectionId },
          correlationId: c.req.header('x-request-id') ?? newId(),
        },
      );
      return c.json({}, 200);
    },
  );
}
